import { and, asc, count, eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { ParkReason } from '~domain/approvals/policy'
import { ROLES, type Role } from '~domain/authz/roles'
import {
  resolveNotesFor,
  TRANSFER_GATE_MESSAGES,
  TRANSFER_PROVIDER_NOT_CONFIRMED_MESSAGE,
  exitEffectOf,
  type TransferExit,
} from '~domain/transfers/ops-gate'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  PARKABLE_STATES,
  parkedExits,
  type TransferState,
} from '~domain/transfers/states'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx, type Tx } from '~server/db/client'
import {
  auditLog,
  customers,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
  outboxEvents,
  stateTransitions,
  transfers,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import { railsProvider } from '~server/providers/rails'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import {
  lockTransfer,
  moveTransfer,
  parkTransfer,
  settleTransfer,
  unparkTransfer,
  type Transfer,
} from '~server/transfers/moves'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
  sessionOf,
} from '~test/setup/test-auth'
import {
  buyTestShares,
  createTestCustomer,
  fundTestCustomer,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { customersBelowZero } from '~test/setup/test-ledger'
import { giveGrant } from '~test/setup/test-step-up'
import { parkedTestDeposit } from '~test/setup/test-transfer'

import { POST as resolveTransfer } from './[transferId]/resolve/route'
import { GET as getOpsTransfer } from './[transferId]/route'
import { GET as listOpsTransfers } from './route'

// The transfer routes of the ops console, called the way Next.js calls
// them, on a real database, with real sessions and real step-up. The
// transfers are made by the flow's own code and moved with its own
// moves, and background work runs against the mock bank.

// Whether a route starts background work. The real kick does nothing
// outside a request, so a call is what is seen.
const kick = vi.hoisted(() => ({ calls: 0 }))
vi.mock('~server/work/kick', () => ({
  kickBackgroundWork: () => {
    kick.calls += 1
    return false
  },
}))

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type OpsTransfer = components['schemas']['OpsTransfer']
type OpsTransferSummary = components['schemas']['OpsTransferSummary']

const handlers: Record<string, Handler> = {
  listOpsTransfers,
  getOpsTransfer,
  resolveTransfer,
}

let t: TestDb
let testAuth: TestAuth
const clock = new Date('2026-04-01T09:00:00.000Z')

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
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

afterEach(() => railsProvider.override(undefined))

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = []): Promise<Person> {
  const totpSecret = `ops-transfers-${crypto.randomUUID()}`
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
  cookie?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  key?: string
}

function call(operationId: string, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)
  if (!contract) throw new Error(`No contract named ${operationId}`)
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const search = options.query
    ? `?${new URLSearchParams(options.query).toString()}`
    : ''
  const headers = new Headers({ origin: TEST_ORIGIN })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${search}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

type Resolvable = Pick<Transfer, 'id' | 'version'>
type WayOut = { to: string; note: string }

const wayOutOf = (transfer: Resolvable, body: WayOut) => ({
  params: { transferId: transfer.id },
  body: { ...body, expectedVersion: transfer.version },
})

/** A code for one way out of one transfer, as the step-up route gives it. */
const verify = async (who: Person, transfer: Resolvable, body: WayOut) =>
  giveGrant(t.db, {
    ...(await sessionOf(testAuth, who)),
    now: clock,
    scope: 'ops:transfer:resolve',
    request: wayOutOf(transfer, body),
  })

/** Asks for a way out, with whatever codes the person has given. */
const ask = (
  who: Person,
  transfer: Resolvable,
  body: WayOut,
  options: CallOptions = {}
) =>
  call('resolveTransfer', {
    cookie: who.cookie,
    ...wayOutOf(transfer, body),
    ...options,
  })

/** Asks for a way out, after a code for it. */
async function resolve(
  who: Person,
  transfer: Resolvable,
  body: WayOut,
  options?: CallOptions
) {
  await verify(who, transfer, body)
  return ask(who, transfer, body, options)
}

const detail = (who: Person, transferId: string) =>
  call('getOpsTransfer', { cookie: who.cookie, params: { transferId } })

const list = (who: Person, query: Record<string, string> = {}) =>
  call('listOpsTransfers', { cookie: who.cookie, query })

// The flow's own code, to put a transfer where a test needs it

const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
  })

const rowOf = async (transferId: string): Promise<Transfer> =>
  (await t.db.select().from(transfers).where(eq(transfers.id, transferId)))[0]

/** Runs background work until the transfer leaves `from`. */
async function workUntilPast(transferId: string, from: TransferState) {
  for (let round = 0; round < 6; round += 1) {
    await work()
    const transfer = await rowOf(transferId)
    if (transfer.state !== from) return transfer
  }
  throw new Error(`Transfer ${transferId} is still ${from}`)
}

/** Moves a transfer with the flow's own moves, in a transaction. */
const moveWith = (
  transferId: string,
  step: (tx: Tx, row: Transfer) => Promise<Transfer>
) => withTx(t.db, async (tx) => step(tx, (await lockTransfer(tx, transferId))!))

const park = (
  transferId: string,
  reason: ParkReason,
  detail = {},
  now = clock
) =>
  moveWith(transferId, (tx, row) =>
    parkTransfer(tx, row, { reason, detail, now })
  )

async function newDeposit(customerId: string, cents = 25_00n) {
  const { transfer } = await withTx(t.db, (tx) =>
    createDeposit(tx, {
      customerId,
      amount: cents,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'user', id: 'user_test' },
      now: clock,
    })
  )
  return transfer
}

async function newWithdrawal(customerId: string, cents = 25_00n) {
  const { transfer } = await withTx(t.db, (tx) =>
    createWithdrawal(tx, {
      customerId,
      amount: cents,
      fundingSourceId: 'fs_demo_savings',
      actor: { type: 'user', id: 'user_test' },
      now: clock,
    })
  )
  return transfer
}

const DEPOSIT_PARKS = ['created', 'submitted', 'pending', 'settled'] as const
const WITHDRAWAL_PARKS = ['created', 'submitting', 'submitted'] as const

/** A deposit of 25.00 parked at `from`, the way the flow gets it there. */
async function depositParkedAt(
  from: (typeof DEPOSIT_PARKS)[number],
  customerId?: string
): Promise<Transfer> {
  const owner = customerId ?? (await createTestCustomer(t)).id
  const created = await newDeposit(owner)
  if (from === 'created') {
    return park(created.id, TRANSFER_REASONS.provider_retries_exhausted)
  }
  // The mock bank takes it, and the pending journal is posted
  await workUntilPast(created.id, 'created')
  if (from === 'pending') {
    await moveWith(created.id, (tx, row) =>
      moveTransfer(tx, row, { to: 'pending' })
    )
  }
  if (from === 'settled') {
    await moveWith(created.id, (tx, row) => settleTransfer(tx, row, clock))
    return park(created.id, TRANSFER_REASONS.late_return_uncovered, {
      returnReason: 'RETURNED_BY_BANK',
    })
  }
  return park(created.id, TRANSFER_REASONS.status_checks_exhausted, {
    checks: 40,
  })
}

/** A withdrawal of 25.00, from a balance of 100.00, parked at `from`. */
async function withdrawalParkedAt(
  from: (typeof WITHDRAWAL_PARKS)[number],
  customerId?: string
): Promise<Transfer> {
  const owner = customerId ?? (await createTestCustomer(t)).id
  await fundTestCustomer(t, owner, 100_00n)
  const created = await newWithdrawal(owner)
  if (from === 'created') {
    return park(created.id, TRANSFER_REASONS.provider_retries_exhausted)
  }
  if (from === 'submitting') {
    // Cleared, and the payout never went out
    await moveWith(created.id, (tx, row) =>
      moveTransfer(tx, row, { to: 'submitting' })
    )
    return park(created.id, TRANSFER_REASONS.provider_retries_exhausted, {
      // As the retry lane writes it, with what the provider said
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Upstream said: account 9900004321 timed out',
      attempts: 33,
      providerMayHave: true,
    })
  }
  // Screened, cleared and taken by the mock bank
  const moved = await workUntilPast(created.id, 'created')
  if (moved.state !== 'submitted') await workUntilPast(created.id, moved.state)
  return park(created.id, TRANSFER_REASONS.status_checks_exhausted, {
    checks: 40,
  })
}

/** What a customer holds in dollars, by bucket, in cents. */
async function usdOf(customerId: string) {
  const usd = (await customerBalances(t.db, customerId)).find(
    (balance) => balance.asset.code === 'USD'
  )
  return {
    available: usd?.available ?? 0n,
    pending: usd?.pending ?? 0n,
    locked: usd?.locked ?? 0n,
  }
}

/** Nothing out of balance, and no customer below zero. */
async function expectLedgerHealthy() {
  expect(await health(t.db)).toMatchObject({
    ok: true,
    assetImbalances: [],
    unbalancedJournals: [],
    balanceMismatches: [],
  })
  expect(await customersBelowZero(t)).toEqual([])
}

const journalsOf = async (transferId: string) =>
  (
    await t.db
      .select({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, transferId))
      .orderBy(asc(ledgerJournals.postedAt), asc(ledgerJournals.kind))
  ).map((row) => row.kind)

const eventsOf = (transferId: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, 'transfer'),
        eq(outboxEvents.aggregateId, transferId)
      )
    )
    .orderBy(asc(outboxEvents.id))

const unparkAuditOf = (transferId: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityId, transferId),
        eq(auditLog.action, 'transfers.transfer.unparked')
      )
    )

/** What a refused request must leave as it was: everything it could write. */
async function footprintOf(transferId: string) {
  const row = await rowOf(transferId)
  const [audit] = await t.db
    .select({ n: count() })
    .from(auditLog)
    .where(eq(auditLog.entityId, transferId))
  const [moves] = await t.db
    .select({ n: count() })
    .from(stateTransitions)
    .where(eq(stateTransitions.aggregateId, transferId))
  return {
    state: row.state,
    version: row.version,
    audit: audit.n,
    moves: moves.n,
    events: (await eventsOf(transferId)).length,
    journals: await journalsOf(transferId),
  }
}

/**
 * The first note that fits a way out of any park. A payout parked at
 * `submitting` here says the provider may have it, and failing one
 * takes the provider's word that it did not.
 */
const noteFor = (parkedFrom: TransferState, to: TransferExit) =>
  resolveNotesFor(exitEffectOf(parkedFrom, to), { providerMayHave: true })[0]

describe('every role against every transfer route', () => {
  // What each caller gets, spelled out. A change to who may do what has
  // to change this table too.
  const expected: Record<string, Record<Role | 'no role', number>> = {
    listOpsTransfers: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    getOpsTransfer: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    // With a fresh grant for the scope, so step-up is not the answer
    resolveTransfer: {
      customer: 403,
      ops_reviewer: 403,
      ops_admin: 200,
      auditor: 403,
      'no role': 403,
    },
  }
  const rows = Object.keys(expected).flatMap((operationId) =>
    [...ROLES, 'no role' as const].map(
      (role) => [operationId, role, expected[operationId][role]] as const
    )
  )

  it('covers every transfer route of the console', () => {
    expect(Object.keys(expected).sort()).toEqual(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/transfers'))
        .map((contract) => contract.operationId)
        .sort()
    )
  })

  it.each(rows)('%s as %s: %i', async (operationId, role, status) => {
    const caller = await person(role === 'no role' ? [] : [role])
    const transfer = await parkedTestDeposit(t, { now: clock })

    const response =
      operationId === 'resolveTransfer'
        ? await resolve(caller, transfer, { to: 'failed', note: 'DUPLICATE' })
        : await call(operationId, {
            cookie: caller.cookie,
            params: { transferId: transfer.id },
          })

    expect(response.status).toBe(status)
    if (status === 403) {
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
    }
    // Read, or refused: the transfer is as it was
    if (operationId !== 'resolveTransfer' || status !== 200) {
      expect((await rowOf(transfer.id)).state).toBe('parked')
    } else {
      expect((await rowOf(transfer.id)).state).toBe('failed')
    }
  })
})

describe('GET /api/ops/v1/transfers', () => {
  it('lists parked transfers oldest first, and every other list newest first, a page at a time', async () => {
    const reviewer = await person(['ops_reviewer'])
    const customer = await createTestCustomer(t)
    const at = (minutes: number) =>
      new Date(Date.parse('2026-02-01T10:00:00.000Z') + minutes * 60_000)
    const parked = [
      await parkedTestDeposit(t, { customerId: customer.id, now: at(2) }),
      await parkedTestDeposit(t, { customerId: customer.id, now: at(0) }),
      await parkedTestDeposit(t, { customerId: customer.id, now: at(1) }),
    ]
    const moving = await newDeposit(customer.id)

    const first = await list(reviewer, {
      state: 'parked',
      customerId: customer.id,
      limit: '2',
    })
    expect(first.status).toBe(200)
    const page1 = (await first.json()) as {
      transfers: OpsTransferSummary[]
      nextCursor: string | null
    }
    expect(page1.transfers.map((row) => row.id)).toEqual([
      parked[1].id,
      parked[2].id,
    ])
    expect(page1.transfers[0]).toMatchObject({
      kind: 'deposit',
      state: 'parked',
      parkedFrom: 'created',
      reason: 'PROVIDER_RETRIES_EXHAUSTED',
      reasonLabel: 'The provider stayed down',
      amount: '25.00',
      asset: 'USD',
      customerId: customer.id,
      createdAt: at(0).toISOString(),
      parkedAt: expect.any(String),
      version: 2,
    })
    expect(page1.nextCursor).toEqual(expect.any(String))

    const second = (await (
      await list(reviewer, {
        state: 'parked',
        customerId: customer.id,
        limit: '2',
        cursor: page1.nextCursor!,
      })
    ).json()) as { transfers: OpsTransferSummary[]; nextCursor: null }
    expect(second.transfers.map((row) => row.id)).toEqual([parked[0].id])
    expect(second.nextCursor).toBeNull()

    // Every state: the newest first, the moving one among them
    const all = (await (
      await list(reviewer, { customerId: customer.id })
    ).json()) as { transfers: OpsTransferSummary[] }
    expect(all.transfers.map((row) => row.id)).toEqual([
      moving.id,
      parked[0].id,
      parked[2].id,
      parked[1].id,
    ])
    expect(all.transfers[0]).toMatchObject({ state: 'created', parkedAt: null })

    // A cursor of the parked list means nothing to a list in the other order
    const crossed = await list(reviewer, {
      customerId: customer.id,
      cursor: page1.nextCursor!,
    })
    expect(crossed.status).toBe(422)
    expect((await problemOf(crossed)).errors?.[0].path).toBe('cursor')
  })

  it('puts the parked queue in the order each was parked, not made, and keeps the last park time', async () => {
    const reviewer = await person(['ops_reviewer'])
    const customer = await createTestCustomer(t)
    const day = (n: number) =>
      new Date(Date.parse('2026-01-10T08:00:00.000Z') + n * 86_400_000)

    // A deposit made on day 0, its late return parked on day 5
    const late = await parkedTestDeposit(t, {
      customerId: customer.id,
      now: day(0),
      parkedAt: day(5),
    })
    // A payout made on day 1, parked on day 2
    const early = await parkedTestDeposit(t, {
      customerId: customer.id,
      now: day(1),
      parkedAt: day(2),
    })
    // Parked on day 1, resumed on day 3 and parked again on day 6
    const again = await parkedTestDeposit(t, {
      customerId: customer.id,
      now: day(0),
      parkedAt: day(1),
    })
    await moveWith(again.id, (tx, row) =>
      unparkTransfer(tx, row, {
        to: 'created',
        actor: { type: 'operator', id: 'user_test' },
        now: day(3),
      })
    )
    // Out of parked, it keeps the time it was last parked
    expect((await rowOf(again.id)).parkedAt).toEqual(day(1))
    await park(
      again.id,
      TRANSFER_REASONS.provider_retries_exhausted,
      {},
      day(6)
    )
    // Parked on day 4
    const middle = await parkedTestDeposit(t, {
      customerId: customer.id,
      now: day(2),
      parkedAt: day(4),
    })

    const read = async (query: Record<string, string>) =>
      (await (await list(reviewer, query)).json()) as {
        transfers: OpsTransferSummary[]
        nextCursor: string | null
      }
    const all = await read({ state: 'parked', customerId: customer.id })
    expect(all.transfers.map((row) => [row.id, row.parkedAt])).toEqual([
      [early.id, day(2).toISOString()],
      [middle.id, day(4).toISOString()],
      [late.id, day(5).toISOString()],
      [again.id, day(6).toISOString()],
    ])

    // Paged by the time of the park too
    const first = await read({
      state: 'parked',
      customerId: customer.id,
      limit: '3',
    })
    const next = await read({
      state: 'parked',
      customerId: customer.id,
      limit: '3',
      cursor: first.nextCursor!,
    })
    expect(
      [...first.transfers, ...next.transfers].map((row) => row.id)
    ).toEqual([early.id, middle.id, late.id, again.id])
    expect(next.nextCursor).toBeNull()

    // The detail says the same
    const body = (await (
      await detail(reviewer, again.id)
    ).json()) as OpsTransfer
    expect(body.parkedAt).toBe(day(6).toISOString())
    expect(body.park?.at).toBe(day(6).toISOString())
  })

  it('narrows by kind, state and customer, and finds one by its id or the provider reference', async () => {
    const reviewer = await person(['ops_reviewer'])
    const customer = await createTestCustomer(t)
    const parkedDeposit = await parkedTestDeposit(t, {
      customerId: customer.id,
      now: clock,
    })
    const withdrawal = await withdrawalParkedAt('submitted', customer.id)
    const ids = async (query: Record<string, string>) =>
      (
        (await (await list(reviewer, query)).json()) as {
          transfers: OpsTransferSummary[]
        }
      ).transfers.map((row) => row.id)

    expect(await ids({ customerId: customer.id, kind: 'withdrawal' })).toEqual([
      withdrawal.id,
    ])
    expect(
      await ids({ customerId: customer.id, kind: 'deposit', state: 'parked' })
    ).toEqual([parkedDeposit.id])
    expect(await ids({ customerId: customer.id, state: 'settled' })).toEqual([])
    expect(await ids({ search: parkedDeposit.id })).toEqual([parkedDeposit.id])
    expect(await ids({ search: parkedDeposit.id.toUpperCase() })).toEqual([
      parkedDeposit.id,
    ])
    expect(withdrawal.providerReference).toEqual(expect.any(String))
    expect(await ids({ search: withdrawal.providerReference! })).toEqual([
      withdrawal.id,
    ])
    expect(await ids({ search: 'no_such_reference' })).toEqual([])

    for (const query of [
      { search: 'two words' } as Record<string, string>,
      { customerId: 'not-a-uuid' },
      { state: 'lost' },
      { kind: 'refund' },
    ]) {
      const response = await list(reviewer, query)
      expect(response.status, JSON.stringify(query)).toBe(422)
    }
  })

  it('lists the stuck ones: parked, behind a dead event, or with an answer nobody can read', async () => {
    const reviewer = await person(['ops_reviewer'])
    const customer = await createTestCustomer(t)
    const make = () =>
      parkedTestDeposit(t, { customerId: customer.id, now: clock })
    const change = (id: string, values: Partial<Transfer>) =>
      t.db.update(transfers).set(values).where(eq(transfers.id, id))
    const [parked, behind, unread, moving] = [
      await make(),
      await make(),
      await make(),
      await make(),
    ]
    const goesOn = { parkedFrom: null, parkedAt: null, failureReason: null }
    await change(behind.id, { ...goesOn, state: 'pending' })
    await change(moving.id, { ...goesOn, state: 'pending' })
    await change(unread.id, {
      ...goesOn,
      state: 'settled',
      failureReason: TRANSFER_REASONS.status_unreadable,
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.aggregateId, behind.id))

    const response = await list(reviewer, {
      customerId: customer.id,
      view: 'stuck',
    })
    const body = (await response.json()) as { transfers: OpsTransferSummary[] }
    expect(new Set(body.transfers.map(({ id }) => id))).toEqual(
      new Set([parked.id, behind.id, unread.id])
    )
  })

  it("never lists a transfer of the caller's own customer account", async () => {
    const both = await person(['ops_admin', 'customer'])
    const own = (await customerOfUser(t.db, both.id))!
    const mine = await parkedTestDeposit(t, { customerId: own.id, now: clock })

    const response = await list(both, { customerId: own.id })
    expect(
      ((await response.json()) as { transfers: unknown[] }).transfers
    ).toEqual([])
    const bySearch = await list(both, { search: mine.id })
    expect(
      ((await bySearch.json()) as { transfers: unknown[] }).transfers
    ).toEqual([])

    // Someone else sees it
    const other = await person(['ops_reviewer'])
    const theirs = await list(other, { search: mine.id })
    expect(
      ((await theirs.json()) as { transfers: { id: string }[] }).transfers
    ).toEqual([expect.objectContaining({ id: mine.id })])
  })
})

describe('GET /api/ops/v1/transfers/{transferId}', () => {
  it('keeps a transfer that moves by itself moving while staff look at it, and no other', async () => {
    const reviewer = await person(['ops_reviewer'])
    const customerId = (await createTestCustomer(t)).id

    const moving = await newDeposit(customerId)
    kick.calls = 0
    expect((await detail(reviewer, moving.id)).status).toBe(200)
    expect(kick.calls).toBe(1)

    // Parked, it waits for a person: looking at it moves nothing
    const parked = await withdrawalParkedAt('submitting')
    kick.calls = 0
    expect((await detail(reviewer, parked.id)).status).toBe(200)
    expect(kick.calls).toBe(0)

    // Nor does a look at a transfer that is not there
    kick.calls = 0
    expect((await detail(reviewer, crypto.randomUUID())).status).toBe(404)
    expect(kick.calls).toBe(0)
  })

  it('shows the facts, why it was parked, the moves, the journals, the events and the ways out', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')

    const response = await detail(admin, transfer.id)

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsTransfer
    expect(body).toMatchObject({
      id: transfer.id,
      kind: 'withdrawal',
      rail: 'bank',
      state: 'parked',
      parkedFrom: 'submitting',
      amount: '25.00',
      asset: 'USD',
      providerKey: `payout:${transfer.id}`,
      providerReference: null,
      version: transfer.version,
      counterparty: {
        kind: 'bank_account',
        label: 'Savings, Sample Credit Union',
        reference: '****9073',
      },
      customer: { id: transfer.customerId, status: 'active', verified: true },
      park: {
        from: 'submitting',
        reason: 'PROVIDER_RETRIES_EXHAUSTED',
        label: 'The provider stayed down',
        providerMayHave: true,
        attempts: 33,
        checks: null,
      },
      hold: null,
      payout: { payable: true, because: null },
      exits: [
        { to: 'submitting', effect: 'resume' },
        { to: 'settled', effect: 'settle' },
        { to: 'failed', effect: 'fail' },
      ],
    })
    expect(body.actions.submitting).toEqual({ allowed: true })
    expect(body.actions.failed).toEqual({ allowed: true })
    expect(body.actions.created).toEqual({
      allowed: false,
      reason: 'TRANSFER_EXIT_NOT_ALLOWED',
      message: TRANSFER_GATE_MESSAGES.TRANSFER_EXIT_NOT_ALLOWED,
    })
    expect(body.timeline.map((step) => [step.state, step.tone])).toEqual([
      ['created', 'done'],
      ['submitting', 'done'],
      ['parked', 'attention'],
    ])
    expect(body.timeline.at(-1)?.description).toBe('The provider stayed down.')
    expect(body.postings?.map((posting) => posting.kind)).toEqual([
      'withdrawal.locked',
    ])
    expect(body.events).toEqual([
      expect.objectContaining({ type: 'transfer.created', status: 'pending' }),
    ])
    expect(body.auditTrail?.entries.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['transfers.transfer.parked'])
    )
    expect(body.auditTrail?.truncated).toBe(false)
    // Nothing raw: not what the provider said, and no stack
    expect(JSON.stringify(body)).not.toMatch(
      /Upstream said|9900004321|\n\s+at /
    )
  })

  it('says a provider call failed in plain words, never what the provider said', async () => {
    const reviewer = await person(['ops_reviewer'])
    // 40.17: the mock bank is down for every try of the hand-over
    const transfer = await newDeposit((await createTestCustomer(t)).id, 40_17n)
    await work()

    const [event] = await eventsOf(transfer.id)
    // The drain kept what the provider said, for the log and engineers
    expect(event).toMatchObject({ status: 'pending', attempts: 1 })
    expect(event.lastError).toContain('ProviderError')
    expect(event.lastError).toContain('mock bank')

    const body = (await (
      await detail(reviewer, transfer.id)
    ).json()) as OpsTransfer
    expect(body.state).toBe('created')
    expect(body.events).toEqual([
      expect.objectContaining({
        // The id its page in the outbox is found by
        eventId: event.eventId,
        type: 'transfer.created',
        status: 'pending',
        attempts: 1,
        lastError: 'The call to the bank failed.',
      }),
    ])
    expect(JSON.stringify(body)).not.toMatch(/mock bank|ProviderError/)
  })

  it('holds back the audit trail from a reviewer, and closes every way out to them', async () => {
    const reviewer = await person(['ops_reviewer'])
    const transfer = await depositParkedAt('pending')

    const body = (await (
      await detail(reviewer, transfer.id)
    ).json()) as OpsTransfer

    expect(body.auditTrail).toBeNull()
    expect(body.postings).not.toBeNull()
    expect(body.events).not.toBeNull()
    expect(body.exits.map((exit) => exit.to)).toEqual([
      'pending',
      'settled',
      'returned',
      'failed',
    ])
    for (const exit of body.exits) {
      expect(body.actions[exit.to]).toMatchObject({
        allowed: false,
        reason: 'TRANSFER_RESOLVE_NOT_PERMITTED',
      })
    }
    expect(body.park).toMatchObject({ checks: 40, label: 'No final answer' })
    expect(body.payout).toBeNull()
  })

  it('shows its postings exactly as the ledger holds them', async () => {
    const admin = await person(['ops_admin'])
    // A deposit that settled and was then returned: four journals
    const transfer = await depositParkedAt('settled')
    expect(
      (
        await resolve(admin, transfer, {
          to: 'returned',
          note: 'CONFIRMED_WITH_BANK',
        })
      ).status
    ).toBe(200)

    const body = (await (
      await detail(admin, transfer.id)
    ).json()) as OpsTransfer

    const held = await t.db
      .select({
        journalId: ledgerJournals.id,
        kind: ledgerJournals.kind,
        account: ledgerAccounts.code,
        bucket: ledgerEntries.bucket,
        side: ledgerEntries.direction,
        amount: ledgerEntries.amount,
      })
      .from(ledgerEntries)
      .innerJoin(ledgerJournals, eq(ledgerJournals.id, ledgerEntries.journalId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(eq(ledgerJournals.reference, transfer.id))
    const line = (entry: {
      journalId: string
      kind: string
      account: string
      bucket: string
      side: string
      amount: bigint
    }) =>
      `${entry.journalId} ${entry.kind} ${entry.account} ${entry.bucket} ${entry.side} ${entry.amount}`
    const shown = body.postings!.flatMap((posting) =>
      posting.entries.map((entry) =>
        line({
          journalId: posting.id,
          kind: posting.kind,
          account: entry.account.code,
          bucket: entry.bucket.code,
          side: entry.side,
          // USD has two decimals: the string without its point is cents
          amount: BigInt(entry.amount.replace('.', '')),
        })
      )
    )
    expect(shown.sort()).toEqual(held.map(line).sort())
    expect(body.postings!.map((posting) => posting.kind).sort()).toEqual(
      [
        'deposit.initiated',
        'deposit.initiated.reverted',
        'deposit.settled',
        'deposit.settled.reverted',
      ].sort()
    )
    for (const posting of body.postings!) {
      for (const entry of posting.entries) {
        expect(entry.amount).toMatch(/^\d+\.\d{2}$/)
        expect(entry.bucket.name).not.toBe(entry.bucket.code)
      }
    }
  })

  it('says whether the customer of a payout can be paid right now', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')
    const shown = async (standing: Partial<typeof customers.$inferInsert>) => {
      await t.db
        .update(customers)
        .set(standing)
        .where(eq(customers.id, transfer.customerId))
      return (await (await detail(admin, transfer.id)).json()) as OpsTransfer
    }

    const frozen = await shown({ status: 'restricted', freezes: 1 })
    expect(frozen.payout).toEqual({
      payable: false,
      because: 'the account is frozen',
      frozenSince: true,
    })
    // The gate still lets it go back: the payout parks it again if so
    expect(frozen.actions.submitting).toEqual({ allowed: true })
    // Once the account goes on, it is still one of before the freeze
    expect((await shown({ status: 'active' })).payout).toEqual({
      payable: true,
      because: null,
      frozenSince: true,
    })
    expect((await shown({ freezes: 0 })).payout?.frozenSince).toBe(false)
  })

  it("answers 404 for the caller's own transfer, for one that does not exist, and 422 for an id that is not one", async () => {
    const both = await person(['ops_admin', 'customer'])
    const own = (await customerOfUser(t.db, both.id))!
    const mine = await parkedTestDeposit(t, { customerId: own.id, now: clock })
    for (const transferId of [mine.id, crypto.randomUUID()]) {
      const response = await detail(both, transferId)
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    const malformed = await detail(both, 'not-a-uuid')
    expect(malformed.status).toBe(422)
    expect((await problemOf(malformed)).errors?.[0].path).toBe('transferId')
  })
})

/** Every way out of every park the machine allows, with what it leaves. */
const EXITS: {
  kind: 'deposit' | 'withdrawal'
  from: TransferState
  to: TransferExit
}[] = [
  ...DEPOSIT_PARKS.flatMap((from) =>
    (
      ({
        created: ['created', 'failed'],
        submitted: ['submitted', 'settled', 'returned', 'failed'],
        pending: ['pending', 'settled', 'returned', 'failed'],
        settled: ['settled', 'returned'],
      }) as const
    )[from].map((to) => ({ kind: 'deposit' as const, from, to }))
  ),
  ...WITHDRAWAL_PARKS.flatMap((from) =>
    (
      ({
        created: ['created', 'failed'],
        submitting: ['submitting', 'settled', 'failed'],
        submitted: ['submitted', 'settled', 'failed'],
      }) as const
    )[from].map((to) => ({ kind: 'withdrawal' as const, from, to }))
  ),
]

/** The dollars of the customer after each way out, in cents. */
function balanceAfter(
  kind: 'deposit' | 'withdrawal',
  from: TransferState,
  to: TransferExit
) {
  const effect = exitEffectOf(from, to)
  if (kind === 'deposit') {
    const before =
      from === 'created'
        ? { available: 0n, pending: 0n, locked: 0n }
        : from === 'settled'
          ? { available: 25_00n, pending: 0n, locked: 0n }
          : { available: 0n, pending: 25_00n, locked: 0n }
    if (effect === 'resume') return before
    if (effect === 'settle')
      return { available: 25_00n, pending: 0n, locked: 0n }
    return { available: 0n, pending: 0n, locked: 0n }
  }
  if (effect === 'resume')
    return { available: 75_00n, pending: 0n, locked: 25_00n }
  if (effect === 'settle') return { available: 75_00n, pending: 0n, locked: 0n }
  return { available: 100_00n, pending: 0n, locked: 0n }
}

/** The journals the transfer has after each way out. */
function journalsAfter(
  kind: 'deposit' | 'withdrawal',
  from: TransferState,
  to: TransferExit
): string[] {
  const effect = exitEffectOf(from, to)
  if (kind === 'withdrawal') {
    if (effect === 'resume') return ['withdrawal.locked']
    if (effect === 'settle') return ['withdrawal.locked', 'withdrawal.settled']
    return ['withdrawal.locked', 'withdrawal.locked.reverted']
  }
  const posted =
    from === 'created'
      ? []
      : from === 'settled'
        ? ['deposit.initiated', 'deposit.settled']
        : ['deposit.initiated']
  if (effect === 'resume') return posted
  if (effect === 'settle') return [...posted, 'deposit.settled']
  return [...posted, ...posted.map((kind) => `${kind}.reverted`).reverse()]
}

describe('POST /api/ops/v1/transfers/{transferId}/resolve', () => {
  it('has a case for each way out the machine allows, and no other', () => {
    const allowed = (['deposit', 'withdrawal'] as const).flatMap((kind) =>
      PARKABLE_STATES[kind].flatMap((from) =>
        parkedExits(kind, from).map((to) => `${kind} ${from} ${to}`)
      )
    )
    expect(
      EXITS.map(({ kind, from, to }) => `${kind} ${from} ${to}`).sort()
    ).toEqual(allowed.sort())
  })

  it.each(
    EXITS.map(
      (exit) =>
        [`${exit.kind} parked at ${exit.from} to ${exit.to}`, exit] as const
    )
  )(
    '%s: lands where unparkTransfer says, with the ledger balanced',
    async (_, { kind, from, to }) => {
      const admin = await person(['ops_admin'])
      const transfer =
        kind === 'deposit'
          ? await depositParkedAt(from as (typeof DEPOSIT_PARKS)[number])
          : await withdrawalParkedAt(from as (typeof WITHDRAWAL_PARKS)[number])
      const eventsBefore = (await eventsOf(transfer.id)).length
      const note = noteFor(from, to)

      const response = await resolve(admin, transfer, { to, note })

      expect(response.status).toBe(200)
      const body = (await response.json()) as OpsTransfer
      const row = await rowOf(transfer.id)
      const effect = exitEffectOf(from, to)
      expect(row).toMatchObject({ state: to, parkedFrom: null })
      expect(body).toMatchObject({
        state: to,
        parkedFrom: null,
        version: row.version,
        park: null,
        exits: [],
      })
      if (effect === 'resume') {
        expect(row).toMatchObject({
          failureReason: null,
          attempt: 0,
          resumes: 1,
        })
      }
      if (effect === 'fail' || effect === 'return') {
        expect(row.failureReason).toBe(note)
      }

      // The money is where the way out puts it, and the ledger agrees
      expect(await usdOf(transfer.customerId)).toEqual(
        balanceAfter(kind, from, to)
      )
      expect((await journalsOf(transfer.id)).sort()).toEqual(
        journalsAfter(kind, from, to).sort()
      )
      expect(body.postings?.map((posting) => posting.kind).sort()).toEqual(
        journalsAfter(kind, from, to).sort()
      )
      await expectLedgerHealthy()

      // The move, by the person, with the note
      const moves = await t.db
        .select()
        .from(stateTransitions)
        .where(eq(stateTransitions.aggregateId, transfer.id))
        .orderBy(asc(stateTransitions.id))
      expect(moves.at(-1)).toMatchObject({
        fromState: 'parked',
        toState: to,
        reason: effect === 'resume' ? 'RESUMED' : note,
        detail: { note },
        actorType: 'operator',
        actorId: admin.id,
        requestId: response.headers.get('x-request-id'),
      })

      // One audit row, at high severity, with who and why
      const audit = await unparkAuditOf(transfer.id)
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({
        actorType: 'operator',
        actorId: admin.id,
        severity: 'high',
        trigger: 'api',
        requestId: response.headers.get('x-request-id'),
        before: { state: 'parked', parkedFrom: from },
        after: { state: to, reason: note },
      })

      // A way back to a hand-over runs it again under one new event
      const events = await eventsOf(transfer.id)
      const redrive =
        effect === 'resume' && (to === 'created' || to === 'submitting')
      expect(events).toHaveLength(eventsBefore + (redrive ? 1 : 0))
      if (redrive) {
        expect(events.at(-1)).toMatchObject({
          type: to === 'created' ? 'transfer.created' : 'transfer.cleared',
          status: 'pending',
        })
      }
    }
  )

  it('parks a payout again, and calls no provider, when its customer still cannot be paid', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, transfer.customerId))
    const calls = { payout: 0, deposit: 0, status: 0 }
    railsProvider.override({
      submitDeposit: async () => {
        calls.deposit += 1
        throw new Error('not called')
      },
      submitPayout: async () => {
        calls.payout += 1
        throw new Error('not called')
      },
      getTransfer: async () => {
        calls.status += 1
        throw new Error('not called')
      },
    })

    const response = await resolve(admin, transfer, {
      to: 'submitting',
      note: 'CUSTOMER_PAYABLE_AGAIN',
    })
    expect(response.status).toBe(200)
    expect((await rowOf(transfer.id)).state).toBe('submitting')

    await workUntilPast(transfer.id, 'submitting')

    const row = await rowOf(transfer.id)
    expect(row).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitting',
      failureReason: TRANSFER_REASONS.customer_not_payable,
    })
    expect(calls.payout).toBe(0)
    // The money stays locked, and nothing was posted
    expect(await usdOf(transfer.customerId)).toEqual({
      available: 75_00n,
      pending: 0n,
      locked: 25_00n,
    })
    expect(await journalsOf(transfer.id)).toEqual(['withdrawal.locked'])
    const body = (await (
      await detail(admin, transfer.id)
    ).json()) as OpsTransfer
    expect(body.park).toMatchObject({
      reason: 'CUSTOMER_NOT_PAYABLE',
      providerMayHave: true,
      because: 'the account is frozen',
    })
    await expectLedgerHealthy()
  })

  it('refuses a way out the gate does not allow, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    const parkedEarly = await withdrawalParkedAt('created')
    const moving = await newDeposit((await createTestCustomer(t)).id)

    const cases: [
      Pick<Transfer, 'id' | 'version'>,
      { to: string; note: string },
      number,
      string,
    ][] = [
      // Further along than it was: never sent on to the payout
      [
        parkedEarly,
        { to: 'submitting', note: 'CONFIRMED_WITH_BANK' },
        409,
        'TRANSFER_EXIT_NOT_ALLOWED',
      ],
      [
        parkedEarly,
        { to: 'settled', note: 'CONFIRMED_WITH_BANK' },
        409,
        'TRANSFER_EXIT_NOT_ALLOWED',
      ],
      // A state of the other kind
      [
        parkedEarly,
        { to: 'pending', note: 'CONFIRMED_WITH_BANK' },
        409,
        'TRANSFER_EXIT_NOT_ALLOWED',
      ],
      // Not parked at all
      [moving, { to: 'failed', note: 'DUPLICATE' }, 409, 'TRANSFER_NOT_PARKED'],
    ]
    for (const [transfer, body, status, code] of cases) {
      const before = await footprintOf(transfer.id)
      const response = await resolve(admin, transfer, body)
      expect(response.status, `${body.to} ${code}`).toBe(status)
      const problem = await problemOf(response)
      expect(problem.code).toBe(code)
      expect(problem.detail).toBe(
        TRANSFER_GATE_MESSAGES[code as keyof typeof TRANSFER_GATE_MESSAGES]
      )
      expect(await footprintOf(transfer.id)).toEqual(before)
    }
    await expectLedgerHealthy()
  })

  it('refuses to settle a payout the provider never received, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    for (const parkDetail of [
      // Cleared for a customer who could no longer be paid: never sent
      { because: 'customer is restricted' },
      // The first try found the customer not payable
      { because: 'customer is restricted', providerMayHave: false },
    ]) {
      const owner = (await createTestCustomer(t)).id
      await fundTestCustomer(t, owner, 100_00n)
      const created = await newWithdrawal(owner)
      await moveWith(created.id, (tx, row) =>
        moveTransfer(tx, row, { to: 'submitting' })
      )
      const transfer = await park(
        created.id,
        TRANSFER_REASONS.customer_not_payable,
        parkDetail
      )
      const body = (await (
        await detail(admin, transfer.id)
      ).json()) as OpsTransfer
      expect(body.actions.settled).toEqual({
        allowed: false,
        reason: 'TRANSFER_NOT_HANDED_OVER',
        message: TRANSFER_GATE_MESSAGES.TRANSFER_NOT_HANDED_OVER,
      })
      expect(body.actions.failed).toEqual({ allowed: true })

      const before = await footprintOf(transfer.id)
      const response = await resolve(admin, transfer, {
        to: 'settled',
        note: 'CONFIRMED_WITH_PROVIDER',
      })
      expect(response.status).toBe(409)
      expect((await problemOf(response)).code).toBe('TRANSFER_NOT_HANDED_OVER')
      expect(await footprintOf(transfer.id)).toEqual(before)
    }
    await expectLedgerHealthy()
  })

  it('fails a payout the provider may have taken only with its word that it did not', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')
    const before = await footprintOf(transfer.id)
    for (const note of [
      'DUPLICATE',
      'CONFIRMED_WITH_BANK',
      'CUSTOMER_REQUEST',
    ]) {
      const response = await resolve(admin, transfer, { to: 'failed', note })
      expect(response.status, note).toBe(409)
      const problem = await problemOf(response)
      expect(problem.code).toBe('TRANSFER_PROVIDER_NOT_CONFIRMED')
      expect(problem.detail).toBe(TRANSFER_PROVIDER_NOT_CONFIRMED_MESSAGE)
      expect(await footprintOf(transfer.id)).toEqual(before)
    }

    const response = await resolve(admin, transfer, {
      to: 'failed',
      note: 'CONFIRMED_WITH_PROVIDER',
    })
    expect(response.status).toBe(200)
    expect((await rowOf(transfer.id)).state).toBe('failed')
    await expectLedgerHealthy()
  })

  it('treats a payout parked when its tries ran out, before parks said so, as one the provider may have', async () => {
    const admin = await person(['ops_admin'])
    const owner = (await createTestCustomer(t)).id
    await fundTestCustomer(t, owner, 100_00n)
    const created = await newWithdrawal(owner)
    await moveWith(created.id, (tx, row) =>
      moveTransfer(tx, row, { to: 'submitting' })
    )
    // As the retry lane wrote it before it recorded providerMayHave
    const transfer = await park(
      created.id,
      TRANSFER_REASONS.provider_retries_exhausted,
      {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Upstream said no',
        attempts: 33,
      }
    )
    const body = (await (
      await detail(admin, transfer.id)
    ).json()) as OpsTransfer
    expect(body.park?.providerMayHave).toBe(true)
    expect(body.actions.settled).toEqual({ allowed: true })

    const before = await footprintOf(transfer.id)
    const refused = await resolve(admin, transfer, {
      to: 'failed',
      note: 'DUPLICATE',
    })
    expect(refused.status).toBe(409)
    expect((await problemOf(refused)).code).toBe(
      'TRANSFER_PROVIDER_NOT_CONFIRMED'
    )
    expect(await footprintOf(transfer.id)).toEqual(before)

    const failed = await resolve(admin, transfer, {
      to: 'failed',
      note: 'CONFIRMED_WITH_PROVIDER',
    })
    expect(failed.status).toBe(200)
    await expectLedgerHealthy()
  })

  it('fails a payout parked after the provider took it only with its word, whatever the park says', async () => {
    const admin = await person(['ops_admin'])
    // Taken by the bank, then parked when the status checks ran out
    const transfer = await withdrawalParkedAt('submitted')
    const body = (await (
      await detail(admin, transfer.id)
    ).json()) as OpsTransfer
    expect(body.park).toMatchObject({
      from: 'submitted',
      reason: 'STATUS_CHECKS_EXHAUSTED',
      providerMayHave: true,
    })

    const before = await footprintOf(transfer.id)
    for (const note of ['CONFIRMED_WITH_BANK', 'DUPLICATE']) {
      const refused = await resolve(admin, transfer, { to: 'failed', note })
      expect(refused.status, note).toBe(409)
      expect((await problemOf(refused)).code).toBe(
        'TRANSFER_PROVIDER_NOT_CONFIRMED'
      )
      expect(await footprintOf(transfer.id)).toEqual(before)
    }

    const failed = await resolve(admin, transfer, {
      to: 'failed',
      note: 'CONFIRMED_WITH_PROVIDER',
    })
    expect(failed.status).toBe(200)
    await expectLedgerHealthy()
  })

  it('refuses a note that does not fit the way out, and a body that is not valid', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')
    const before = await footprintOf(transfer.id)
    // The route takes the two apart, so a code can be asked for them
    const unfit = await resolve(admin, transfer, {
      to: 'settled',
      note: 'DUPLICATE',
    })
    expect(unfit.status).toBe(422)
    expect((await problemOf(unfit)).code).toBe('VALIDATION_FAILED')
    // These it does not take, and nobody is asked for a code first
    for (const body of [
      { to: 'failed', note: 'Looks wrong', expectedVersion: transfer.version },
      { to: 'parked', note: 'DUPLICATE', expectedVersion: transfer.version },
      { to: 'failed', note: 'DUPLICATE', expectedVersion: 0 },
      { to: 'failed', expectedVersion: transfer.version },
    ]) {
      const response = await call('resolveTransfer', {
        cookie: admin.cookie,
        params: { transferId: transfer.id },
        body,
      })
      expect(response.status, JSON.stringify(body)).toBe(422)
      expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    }
    expect(await footprintOf(transfer.id)).toEqual(before)
  })

  it('answers 404 to the customer the transfer belongs to, even with every permission and an old copy', async () => {
    const both = await person(['ops_admin', 'customer'])
    const own = (await customerOfUser(t.db, both.id))!
    const mine = await parkedTestDeposit(t, { customerId: own.id, now: clock })
    const before = await footprintOf(mine.id)
    for (const version of [mine.version, 7]) {
      const response = await resolve(
        both,
        { id: mine.id, version },
        { to: 'failed', note: 'DUPLICATE' }
      )
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    expect(await footprintOf(mine.id)).toEqual(before)

    // Someone else can
    const other = await person(['ops_admin'])
    expect(
      (await resolve(other, mine, { to: 'failed', note: 'DUPLICATE' })).status
    ).toBe(200)
  })

  it('refuses an old copy with STALE_RECORD, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await depositParkedAt('created')
    // A change made since the person loaded it
    await t.db
      .update(transfers)
      .set({ nextAttemptAt: clock })
      .where(eq(transfers.id, transfer.id))
    const before = await footprintOf(transfer.id)

    const response = await resolve(admin, transfer, {
      to: 'failed',
      note: 'DUPLICATE',
    })

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'STALE_RECORD',
      detail: expect.stringContaining('Reload'),
    })
    expect(await footprintOf(transfer.id)).toEqual(before)
  })

  it('runs a repeated request once: one move, one audit row, one event', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('submitting')
    const key = crypto.randomUUID()
    const body = { to: 'submitting', note: 'PROVIDER_WORKING_AGAIN' }
    const eventsBefore = (await eventsOf(transfer.id)).length

    const first = await resolve(admin, transfer, body, { key })
    const again = await ask(admin, transfer, body, { key })

    expect(first.status).toBe(200)
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(await unparkAuditOf(transfer.id)).toHaveLength(1)
    expect(await eventsOf(transfer.id)).toHaveLength(eventsBefore + 1)
    const moves = await t.db
      .select()
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateId, transfer.id),
          eq(stateTransitions.fromState, 'parked')
        )
      )
    expect(moves).toHaveLength(1)
  })

  it('asks for a fresh code for every resolve, and spends it on the write', async () => {
    const admin = await person(['ops_admin'])
    const first = await depositParkedAt('created')
    const second = await depositParkedAt('created')
    const fail = { to: 'failed', note: 'DUPLICATE' }

    const unverified = await ask(admin, first, fail)
    expect(unverified.status).toBe(403)
    expect(await problemOf(unverified)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:transfer:resolve',
    })
    expect((await rowOf(first.id)).state).toBe('parked')

    // A code for the first does nothing for the second, before or after
    await verify(admin, first, fail)
    const early = await ask(admin, second, fail)
    expect((await problemOf(early)).code).toBe('STEP_UP_REQUIRED')
    expect((await ask(admin, first, fail)).status).toBe(200)
    const late = await ask(admin, second, fail)
    expect((await problemOf(late)).code).toBe('STEP_UP_REQUIRED')
    expect((await rowOf(first.id)).state).toBe('failed')
    expect((await rowOf(second.id)).state).toBe('parked')
  })

  it('keeps the code for a request the gate refused, and asks for one for another choice', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await withdrawalParkedAt('created')
    const carryOn = { to: 'submitting', note: 'CONFIRMED_WITH_BANK' }
    expect((await resolve(admin, transfer, carryOn)).status).toBe(409)
    // The gate again, and not the question for a code
    const again = await problemOf(await ask(admin, transfer, carryOn))
    expect(again.code).toBe('TRANSFER_EXIT_NOT_ALLOWED')

    const giveUp = { to: 'failed', note: 'CUSTOMER_REQUEST' }
    const other = await problemOf(await ask(admin, transfer, giveUp))
    expect(other.code).toBe('STEP_UP_REQUIRED')
    expect((await resolve(admin, transfer, giveUp)).status).toBe(200)
  })

  it('refuses to return a deposit the customer has spent, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    const transfer = await depositParkedAt('settled')
    await buyTestShares(t, transfer.customerId, { cents: 25_00n })
    const before = await footprintOf(transfer.id)

    const response = await resolve(admin, transfer, {
      to: 'returned',
      note: 'CONFIRMED_WITH_BANK',
    })

    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('INSUFFICIENT_FUNDS')
    expect(await footprintOf(transfer.id)).toEqual(before)
    await expectLedgerHealthy()
    // Keeping it is still open: it stays settled, and the bank is not asked again
    const kept = await resolve(admin, transfer, {
      to: 'settled',
      note: 'CONFIRMED_WITH_BANK',
    })
    expect(kept.status).toBe(200)
    expect((await rowOf(transfer.id)).state).toBe('settled')
  })

  it("looks at the person's roles again once it holds the row", async () => {
    const admin = await person(['ops_admin'])
    const transfer = await depositParkedAt('created')

    // The role is taken away while the request waits for the row. The
    // request passed the check made before its transaction began.
    let settled = false
    const { request } = await withTx(t.db, async (tx) => {
      await lockTransfer(tx, transfer.id)
      await setRoles(tx, { userId: admin.id, roles: [], grantedBy: 'x' })
      const request = resolve(admin, transfer, {
        to: 'failed',
        note: 'DUPLICATE',
      }).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      return { request }
    })

    const response = await request
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect((await rowOf(transfer.id)).state).toBe('parked')
    expect(await unparkAuditOf(transfer.id)).toEqual([])
  })

  it('lets exactly one of two people at the same moment through', async () => {
    const transfer = await depositParkedAt('created')
    const riley = await person(['ops_admin'])
    const morgan = await person(['ops_admin'])

    const responses = await Promise.all([
      resolve(riley, transfer, { to: 'failed', note: 'DUPLICATE' }),
      resolve(morgan, transfer, {
        to: 'created',
        note: 'PROVIDER_WORKING_AGAIN',
      }),
    ])

    const statuses = responses.map((response) => response.status)
    expect(statuses.filter((status) => status === 200)).toHaveLength(1)
    const loser = responses.find((response) => response.status !== 200)!
    expect(loser.status).toBe(409)
    expect((await problemOf(loser)).code).toBe('STALE_RECORD')
    expect(await unparkAuditOf(transfer.id)).toHaveLength(1)
  })
})
