import { count, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { ROLES, type Role } from '~domain/authz/roles'
import { depositInitiated, depositSettled } from '~domain/ledger/templates'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import {
  auditLog,
  ledgerJournals,
  reconBreaks,
  reconMatches,
  reconSources,
  transfers,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { listAuditEntries } from '~server/audit/ops-audit'
import { reconciliationSweeper } from '~server/reconciliation/sweeper'
import { lockTransfer, unparkTransfer } from '~server/transfers/moves'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { openTestBreak, type TestBreakOptions } from '~test/setup/test-break'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'
import { parkedTestDeposit } from '~test/setup/test-transfer'

import { POST as verifyStepUp } from '../../../v1/step-up/verify/route'
import { POST as resolveReconBreak } from './breaks/[breakId]/resolve/route'
import { GET as getReconBreak } from './breaks/[breakId]/route'
import { GET as listReconBreaks } from './breaks/route'
import { GET as getReconStatement } from './statements/[statementId]/route'
import { GET as listReconStatements } from './statements/route'

// The reconciliation routes, called the way Next.js calls them, on a
// real database, with real sessions and real step-up.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type Break = components['schemas']['ReconBreak']
type Summary = components['schemas']['ReconBreakSummary']
type Statement = components['schemas']['ReconStatement']

const handlers: Record<string, Handler> = {
  listReconStatements,
  getReconStatement,
  listReconBreaks,
  getReconBreak,
  resolveReconBreak,
  verifyStepUp,
}
const SCOPE = 'ops:recon:resolve'

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-02-20T09:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  await t.db.insert(reconSources).values({
    source: 'bank',
    watchingSince: clock,
    nextRunAt: new Date('2027-01-01T00:00:00.000Z'),
  })
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})
// A break of one test is no line another could pair with
beforeEach(async () => {
  await t.db
    .update(reconBreaks)
    .set({
      state: 'resolved',
      reason: 'EXPLAINED_OUTSIDE',
      resolvedBy: 'test',
      endedAt: clock,
    })
    .where(eq(reconBreaks.state, 'open'))
})

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = []): Promise<Person> {
  const totpSecret = `ops-recon-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return {
    id: user.id,
    name: user.name,
    totpSecret,
    cookie: await signIn(testAuth, user),
  }
}

interface CallOptions {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  key?: string
}

function call(who: Person, operationId: string, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)!
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const search = new URLSearchParams(options.query).toString()
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: who.cookie })
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${search && `?${search}`}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const codeOf = async (response: Response) =>
  ((await response.json()) as Problem).code

async function verify(who: Person) {
  clock = new Date(clock.getTime() + 30_000)
  const response = await call(who, 'verifyStepUp', {
    body: {
      scope: SCOPE,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
}
async function verifiedAdmin() {
  const admin = await person(['ops_admin'])
  await verify(admin)
  return admin
}

const resolve = (
  who: Person,
  row: { id: string; version: number },
  body: Record<string, unknown> = { reason: 'EXPLAINED_OUTSIDE' },
  key?: string
) =>
  call(who, 'resolveReconBreak', {
    params: { breakId: row.id },
    body: { expectedVersion: row.version, ...body },
    key,
  })
const detail = (who: Person, breakId: string) =>
  call(who, 'getReconBreak', { params: { breakId } })
const breakOf = async (who: Person, breakId: string) => {
  const response = await detail(who, breakId)
  expect(response.status).toBe(200)
  return (await response.json()) as Break
}
const listed = async (who: Person, query: Record<string, string> = {}) =>
  (
    (await (await call(who, 'listReconBreaks', { query })).json()) as {
      breaks: Summary[]
    }
  ).breaks.map((row) => row.id)

const journalCount = async () =>
  (await t.db.select({ n: count() }).from(ledgerJournals))[0].n

describe('every role against every reconciliation route', () => {
  const READ = {
    customer: 403,
    ops_reviewer: 200,
    ops_admin: 200,
    auditor: 200,
    'no role': 403,
  }
  const expected: Record<string, Record<Role | 'no role', number>> = {
    listReconStatements: READ,
    getReconStatement: READ,
    listReconBreaks: READ,
    getReconBreak: READ,
    // With a fresh grant for the scope, so step-up is not the answer
    resolveReconBreak: { ...READ, ops_reviewer: 403, auditor: 403 },
  }

  it('covers every route of the area', () => {
    expect(
      contracts
        .filter((c) => c.path.startsWith('/api/ops/v1/reconciliation'))
        .map((c) => c.operationId)
        .sort()
    ).toEqual(Object.keys(expected).sort())
  })

  it.each(
    Object.keys(expected).flatMap((operationId) =>
      [...ROLES, 'no role' as const].map(
        (role) => [operationId, role, expected[operationId][role]] as const
      )
    )
  )('%s as %s: %i', async (operationId, role, status) => {
    const who = await person(role === 'no role' ? [] : [role])
    await verify(who)
    const row = await openTestBreak(t)
    const response =
      operationId === 'resolveReconBreak'
        ? await resolve(who, row)
        : await call(who, operationId, {
            params: { breakId: row.id, statementId: row.statement.id },
          })
    expect(response.status).toBe(status)
    if (status === 403) expect(await codeOf(response)).toBe('FORBIDDEN')
  })
})

describe('reading breaks', () => {
  it('lists the longest wait first, by state and type, a page at a time', async () => {
    const who = await person(['auditor'])
    const at = (hour: number) => new Date(Date.UTC(2026, 1, 19, hour))
    const [late, early, twice] = [
      await openTestBreak(t, { openedAt: at(5) }),
      await openTestBreak(t, { openedAt: at(3) }),
      await openTestBreak(t, { openedAt: at(4), type: 'duplicate_at_bank' }),
    ].map((row) => row.id)
    expect(await listed(who)).toEqual([early, twice, late])
    expect(await listed(who, { type: 'duplicate_at_bank' })).toEqual([twice])

    const first = await call(who, 'listReconBreaks', { query: { limit: '2' } })
    const { nextCursor } = (await first.json()) as { nextCursor: string }
    expect(await listed(who, { limit: '2', cursor: nextCursor })).toEqual([
      late,
    ])
    const wrong = await call(who, 'listReconBreaks', {
      query: { state: 'cleared', cursor: nextCursor },
    })
    expect(wrong.status).toBe(422)
  })

  it('says what it is, what to do next and what each role may do', async () => {
    const row = await openTestBreak(t)
    const admin = await breakOf(await person(['ops_admin']), row.id)
    expect(admin).toMatchObject({
      typeLabel: 'Unknown bank line',
      difference: '75.00',
      bankAmount: '75.00',
      ledgerAmount: null,
      nextStep: expect.stringContaining('Ask the bank what this line is'),
      reasons: ['OFFSET_AT_BANK', 'EXPLAINED_OUTSIDE'],
      offsets: [],
      actions: {
        OFFSET_AT_BANK: { allowed: false, reason: 'RECON_NO_OFFSET_LINE' },
        EXPLAINED_OUTSIDE: { allowed: true },
      },
      auditTrail: { entries: [] },
    })
    const reviewer = await breakOf(await person(['ops_reviewer']), row.id)
    expect(reviewer.actions.EXPLAINED_OUTSIDE).toMatchObject({
      allowed: false,
      reason: 'RECON_RESOLVE_NOT_PERMITTED',
    })
    expect(reviewer.auditTrail).toBeNull()
  })

  it('hides a break about the own account everywhere, and keeps the sums whole', async () => {
    const own = await person(['customer', 'ops_admin'])
    const customer = await customerOfUser(t.db, own.id)
    const transfer = await parkedTestDeposit(t, { customerId: customer!.id })
    const row = await openTestBreak(t, {
      type: 'duplicate_at_bank',
      transferId: transfer.id,
      cents: 12_00n,
    })
    const other = await person(['ops_admin'])
    await verify(own)

    expect(await listed(other)).toEqual([row.id])
    expect(await listed(own)).toEqual([])
    expect((await detail(other, row.id)).status).toBe(200)
    expect((await detail(own, row.id)).status).toBe(404)
    expect((await resolve(own, row)).status).toBe(404)

    const dayAs = async (who: Person) =>
      (await (
        await call(who, 'getReconStatement', {
          params: { statementId: row.statement.id },
        })
      ).json()) as Statement
    const theirs = await dayAs(other)
    expect(theirs).toMatchObject({ openBreaks: 1, status: 'open' })
    expect(theirs.lines).toHaveLength(1)
    const mine = await dayAs(own)
    expect(mine).toMatchObject({ openBreaks: 0, breaks: [], lines: [] })
    expect(mine.proof).toEqual(theirs.proof)
    // The sums give it away already, and docs/security.md says so
    expect(mine.status).toBe('open')

    // The rows about it are left out of their audit log as well
    expect((await resolve(await verifiedAdmin(), row)).status).toBe(200)
    const about = async (viewerId: string) =>
      (
        await listAuditEntries(t.db, {
          targetId: row.id,
          cursor: null,
          limit: 10,
          auth: testAuth.adapter,
          viewerId,
        })
      ).entries
    expect(await about(other.id)).toHaveLength(1)
    expect(await about(own.id)).toHaveLength(0)
  })
})

describe('ending a break', () => {
  it('asks for a fresh code, and one code covers several', async () => {
    const admin = await person(['ops_admin'])
    const rows = [await openTestBreak(t), await openTestBreak(t)]
    const refused = await resolve(admin, rows[0])
    expect(refused.status).toBe(403)
    expect(await codeOf(refused)).toBe('STEP_UP_REQUIRED')
    await verify(admin)
    for (const row of rows) {
      expect((await resolve(admin, row)).status).toBe(200)
    }
  })

  it('records who and why, posts nothing, and keeps the amount as accepted', async () => {
    const admin = await verifiedAdmin()
    const row = await openTestBreak(t)
    const before = await journalCount()
    const key = crypto.randomUUID()
    const response = await resolve(admin, row, undefined, key)
    expect(await response.json()).toMatchObject({
      state: 'resolved',
      reason: 'EXPLAINED_OUTSIDE',
      nextStep: null,
      timeline: [{ state: 'resolved', description: `By ${admin.name}.` }],
      actions: {
        EXPLAINED_OUTSIDE: { allowed: false, reason: 'RECON_BREAK_NOT_OPEN' },
      },
    })
    // The same request again is the same answer, not a second ending
    expect((await resolve(admin, row, undefined, key)).status).toBe(200)
    const trail = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, row.id))
    expect(trail).toMatchObject([
      {
        action: 'reconciliation.break.resolved',
        actorType: 'operator',
        actorId: admin.id,
      },
    ])
    expect(await journalCount()).toBe(before)

    const day = (await (
      await call(admin, 'getReconStatement', {
        params: { statementId: row.statement.id },
      })
    ).json()) as Statement
    expect(day.status).toBe('accepted')
    expect(day.proof.unexplained).toBe('0.00')
  })

  it('pairs two lines that cancel out, and clears the break on the other', async () => {
    const admin = await verifiedAdmin()
    const row = await openTestBreak(t)
    const back = await openTestBreak(t, { direction: 'out' })
    // Another amount, and the same direction: not offered
    const others: TestBreakOptions[] = [
      { direction: 'out', cents: 74_00n },
      { direction: 'in' },
      { direction: 'out', type: 'not_in_ledger' },
    ]
    const wrong = []
    for (const one of others) wrong.push(await openTestBreak(t, one))

    expect((await breakOf(admin, row.id)).offsets.map((one) => one.id)).toEqual(
      [back.line.id]
    )
    const pair = (offsetLineId?: string) =>
      resolve(admin, row, { reason: 'OFFSET_AT_BANK', offsetLineId })
    expect((await pair()).status).toBe(422)
    for (const one of wrong) {
      const refused = await pair(one.line.id)
      expect(refused.status).toBe(409)
      expect(await codeOf(refused)).toBe('RECON_NO_OFFSET_LINE')
    }
    expect((await pair(back.line.id)).status).toBe(200)

    expect(
      await t.db
        .select()
        .from(reconMatches)
        .where(eq(reconMatches.lineId, row.line.id))
    ).toMatchObject([{ offsetLineId: back.line.id, rule: 'paired_by_person' }])
    expect(await breakOf(admin, back.id)).toMatchObject({
      state: 'cleared',
      otherLine: { id: row.line.id },
    })
  })

  it('never offers a person a line about their own transfer to pair with', async () => {
    const own = await person(['customer', 'ops_admin'])
    const customer = await customerOfUser(t.db, own.id)
    const transfer = await parkedTestDeposit(t, { customerId: customer!.id })
    const row = await openTestBreak(t, { cents: 61_00n })
    const mine = await openTestBreak(t, {
      type: 'duplicate_at_bank',
      transferId: transfer.id,
      direction: 'out',
      cents: 61_00n,
    })
    // Also while the break itself does not say yet whose it is
    await t.db
      .update(reconBreaks)
      .set({ customerId: null, transferId: null })
      .where(eq(reconBreaks.id, mine.id))
    const other = await verifiedAdmin()
    const offered = async (who: Person) =>
      (await breakOf(who, row.id)).offsets.map((one) => one.id)
    expect(await offered(other)).toEqual([mine.line.id])
    expect(await offered(own)).toEqual([])
    await verify(own)
    const refused = await resolve(own, row, {
      reason: 'OFFSET_AT_BANK',
      offsetLineId: mine.line.id,
    })
    expect(await codeOf(refused)).toBe('RECON_NO_OFFSET_LINE')
  })

  it('lets a line be accepted once its transfer has ended, and not before', async () => {
    const admin = await verifiedAdmin()
    const transfer = await parkedTestDeposit(t)
    const row = await openTestBreak(t, {
      type: 'not_in_ledger',
      transferId: transfer.id,
    })
    expect(await breakOf(admin, row.id)).toMatchObject({
      reasons: [],
      nextStep: expect.stringContaining('resolve it the way the bank'),
    })
    expect(await codeOf(await resolve(admin, row))).toBe(
      'RECON_REASON_NOT_ALLOWED'
    )
    await t.db
      .update(transfers)
      .set({ state: 'failed', parkedFrom: null })
      .where(eq(transfers.id, transfer.id))
    expect(await breakOf(admin, row.id)).toMatchObject({
      reasons: ['EXPLAINED_OUTSIDE'],
      nextStep: expect.stringContaining('has ended here'),
    })
    expect((await resolve(admin, row)).status).toBe(200)
  })

  it('lets the return of a deposit that a person kept be accepted, and never says to ask the bank', async () => {
    const admin = await verifiedAdmin()
    const transfer = await parkedTestDeposit(t)
    await t.db
      .update(transfers)
      .set({ parkedFrom: 'settled', providerReference: 'mock_tr_kept' })
      .where(eq(transfers.id, transfer.id))
    await withTx(t.db, async (tx) =>
      unparkTransfer(tx, (await lockTransfer(tx, transfer.id))!, {
        to: 'settled',
        actor: { type: 'operator', id: 'op_morgan' },
        now: clock,
      })
    )
    const row = await openTestBreak(t, {
      type: 'not_in_ledger',
      transferId: transfer.id,
    })
    const { nextStep, reasons } = await breakOf(admin, row.id)
    expect(nextStep).toContain('a person kept it settled')
    expect(nextStep).not.toContain('asked once more')
    expect(reasons).toEqual(['EXPLAINED_OUTSIDE'])
    expect((await resolve(admin, row)).status).toBe(200)
  })

  it('accepts nothing once the ledger has the journal, until a check compares the two', async () => {
    const admin = await verifiedAdmin()
    const customer = await createTestCustomer(t)
    // A deposit that settled, came back, and has just been resolved
    const [transfer] = await t.db
      .insert(transfers)
      .values({
        customerId: customer.id,
        kind: 'deposit',
        rail: 'bank',
        asset: 'USD',
        amount: 44_00n,
        state: 'returned',
        fundingSourceId: 'fs_demo_checking',
        settledAt: clock,
        completedAt: clock,
      })
      .returning()
    const row = await openTestBreak(t, {
      type: 'not_in_ledger',
      transferId: transfer.id,
      direction: 'out',
      cents: 44_00n,
    })
    expect((await breakOf(admin, row.id)).reasons).toEqual([
      'EXPLAINED_OUTSIDE',
    ])
    const deposit = {
      transferId: transfer.id,
      customerId: customer.id,
      amount: 44_00n,
    }
    await withTx(t.db, async (tx) => {
      await post(tx, depositInitiated(deposit))
      await post(tx, depositSettled(deposit))
      await post(tx, depositSettled.revert(deposit))
    })
    expect(await breakOf(admin, row.id)).toMatchObject({
      reasons: [],
      nextStep: expect.stringContaining('has booked this movement since'),
      actions: { EXPLAINED_OUTSIDE: { allowed: false } },
    })
    const refused = await resolve(admin, row)
    expect(refused.status).toBe(409)
    expect(await codeOf(refused)).toBe('RECON_REASON_NOT_ALLOWED')
  })

  it('refuses a reason that does not fit, an old copy and an ended break', async () => {
    const admin = await verifiedAdmin()
    const row = await openTestBreak(t, { type: 'not_in_ledger' })
    const unfit = await resolve(admin, row)
    expect(unfit.status).toBe(409)
    expect(await codeOf(unfit)).toBe('RECON_REASON_NOT_ALLOWED')

    const open = await openTestBreak(t)
    const stale = await resolve(admin, { id: open.id, version: 7 })
    expect(stale.status).toBe(409)
    expect(await codeOf(stale)).toBe('STALE_RECORD')

    expect((await resolve(admin, open)).status).toBe(200)
    const again = await resolve(admin, { id: open.id, version: 2 })
    expect(again.status).toBe(409)
    expect(await codeOf(again)).toBe('RECON_BREAK_NOT_OPEN')
  })

  it('lets one of two people end it', async () => {
    const [one, two] = [await verifiedAdmin(), await verifiedAdmin()]
    const row = await openTestBreak(t)
    const statuses = (
      await Promise.all([resolve(one, row), resolve(two, row)])
    ).map((response) => response.status)
    expect(statuses.sort()).toEqual([200, 409])
  })
})

describe('the statements', () => {
  it('say how far the import came and what no statement covers', async () => {
    const who = await person(['ops_reviewer'])
    const { statement } = await openTestBreak(t)
    const read = async () =>
      (await (await call(who, 'listReconStatements')).json()) as {
        import: components['schemas']['ReconImport']
        statements: components['schemas']['ReconStatementSummary'][]
      }
    const now = clock
    try {
      clock = new Date(statement.periodEnd.getTime() + 60_000)
      const fine = await read()
      expect(fine.import).toMatchObject({
        problem: null,
        coveredTo: statement.periodEnd.toISOString(),
      })
      expect(fine.statements[0]).toMatchObject({
        id: statement.id,
        status: 'open',
        openBreaks: 1,
      })
      clock = new Date(statement.periodEnd.getTime() + 37 * 60 * 60_000)
      expect((await read()).import.problem).toBe('no_statement')
      // As the sweeper counts it
      expect(
        await reconciliationSweeper.run(t.db, { now: clock, budgetMs: 1_000 })
      ).toEqual({ handled: 0, stuck: 1 })
    } finally {
      clock = now
    }
  })

  it('show a break whose two sides are on two days on both', async () => {
    const who = await person(['auditor'])
    const customer = await createTestCustomer(t)
    const row = await openTestBreak(t, { cents: 99_00n })
    const next = await openTestBreak(t)
    // The bank booked 99.00 at 23:59, and the ledger 100.00 after midnight
    const settledAt = new Date(next.statement.periodStart.getTime() + 60_000)
    const [transfer] = await t.db
      .insert(transfers)
      .values({
        customerId: customer.id,
        kind: 'deposit',
        rail: 'bank',
        asset: 'USD',
        amount: 100_00n,
        state: 'settled',
        fundingSourceId: 'fs_demo_checking',
        settledAt,
      })
      .returning()
    const deposit = {
      transferId: transfer.id,
      customerId: customer.id,
      amount: 100_00n,
    }
    const [, { journal }] = await withTx(t.db, (tx) =>
      post(tx, depositInitiated(deposit), depositSettled(deposit))
    )
    await t.db
      .update(reconBreaks)
      .set({
        type: 'amount_differs',
        journalId: journal.id,
        ledgerAmount: 100_00n,
      })
      .where(eq(reconBreaks.id, row.id))
    for (const [day, others] of [
      [row, 0],
      [next, 1],
    ] as const) {
      const body = (await (
        await call(who, 'getReconStatement', {
          params: { statementId: day.statement.id },
        })
      ).json()) as Statement
      expect(body.breaks.map((one) => one.id)).toContain(row.id)
      expect(body.breaks).toHaveLength(1 + others)
      expect(body.openBreaks).toBe(1 + others)
    }
  })

  it('count what no statement covers, without the own movements', async () => {
    const own = await person(['customer', 'ops_reviewer'])
    const other = await person(['ops_reviewer'])
    const counted = async (who: Person) =>
      (
        (await (await call(who, 'listReconStatements')).json()) as {
          import: components['schemas']['ReconImport']
        }
      ).import.notCovered
    const before = await counted(other)
    // Dated today, past every statement of this file
    const customer = await customerOfUser(t.db, own.id)
    await fundTestCustomer(t, customer!.id, 5_00n)
    expect(await counted(other)).toBe(before + 1)
    expect(await counted(own)).toBe(before)
  })

  it('answer 404 for one that is not there', async () => {
    const who = await person(['ops_reviewer'])
    const response = await call(who, 'getReconStatement', {
      params: { statementId: crypto.randomUUID() },
    })
    expect(response.status).toBe(404)
  })
})
