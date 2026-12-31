import { and, eq, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { ROLES, type Role } from '~domain/authz/roles'
import { HOLD_AGGREGATE } from '~domain/compliance/holds'
import {
  screeningEvent,
  screeningEventPayload,
  type ScreeningResolution,
} from '~domain/compliance/screening'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { writeAudit } from '~server/audit/write'
import { setRoles } from '~server/authz/roles'
import {
  decideHold,
  findHold,
  lockHold,
  type ScreeningHold,
} from '~server/compliance/holds'
import { fileApproval } from '~server/approvals/store'
import { encodeHoldCursor } from '~server/compliance/ops'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import {
  auditLog,
  customers,
  idempotencyRecords,
  outboxEvents,
  screeningHolds,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { eventIdFor } from '~server/outbox/event-id'
import { createWithdrawal } from '~server/transfers/create'
import { addDestination } from '~server/transfers/destinations'
import { recordTransition, timelineOf } from '~server/transitions'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestAcusd } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'

import { POST as verifyStepUp } from '../../../v1/step-up/verify/route'
import { POST as rejectHold } from './[holdId]/reject/route'
import { POST as approveApproval } from '../approvals/[approvalId]/approve/route'
import { GET as getApproval } from '../approvals/[approvalId]/route'
import { POST as releaseHold } from './[holdId]/release/route'
import { GET as getHold } from './[holdId]/route'
import { GET as listHolds } from './route'

// readSnapshot as it is, with a way for a test to commit a change
// after the read's snapshot was taken and before it reads anything
const snapshot = vi.hoisted(() => ({
  calls: 0,
  before: undefined as (() => Promise<unknown>) | undefined,
}))
vi.mock('~server/db/snapshot', async (importOriginal) => {
  const real = await importOriginal<typeof import('~server/db/snapshot')>()
  const readSnapshot: typeof real.readSnapshot = (db, read) => {
    snapshot.calls += 1
    return real.readSnapshot(db, async (tx) => {
      // The first statement fixes what the whole read sees
      await tx.execute(sql`SELECT 1`)
      const before = snapshot.before
      snapshot.before = undefined
      await before?.()
      return read(tx)
    })
  }
  return { ...real, readSnapshot }
})

// The hold routes of the ops console, called the way Next.js calls
// them, on a real database, with real sessions and real step-up. Each
// hold is about a transfer with a random id: there is no transfers
// table here, and a hold needs none.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type Hold = components['schemas']['Hold']
type HoldSummary = components['schemas']['HoldSummary']

const handlers: Record<string, Handler> = {
  listHolds,
  getHold,
  releaseHold,
  rejectHold,
  getApproval,
  approveApproval,
  verifyStepUp,
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date()
/** The amount a release needs a second person from. Null for none. */
let secondApprovalFrom: string | null = null

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    get secondApprovalFrom() {
      return secondApprovalFrom
    },
    now: () => clock,
  })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = []): Promise<Person> {
  const totpSecret = `holds-test-${crypto.randomUUID()}`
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

/**
 * Verifies for a scope through the API, with the next code. A scope that
 * covers one request takes the request the code is for.
 */
async function verify(
  who: Person,
  scope: string,
  request?: { params?: Record<string, string>; body?: unknown }
) {
  clock = new Date(clock.getTime() + 30_000)
  const response = await call('verifyStepUp', {
    cookie: who.cookie,
    body: {
      scope,
      request,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
}

type Held = Pick<ScreeningHold, 'id' | 'version'>

const releaseBody = (hold: Held) => ({
  expectedVersion: hold.version,
  note: 'KNOWN_COUNTERPARTY' as const,
})

/** Sends a release with the code it has, if it has one. */
const release = (who: Person, hold: Held, options: CallOptions = {}) =>
  call('releaseHold', {
    cookie: who.cookie,
    params: { holdId: hold.id },
    body: releaseBody(hold),
    ...options,
  })

/** A code for the release of this hold, for this reason, and no other. */
const verifyRelease = (who: Person, hold: Held) =>
  verify(who, 'ops:hold:release', {
    params: { holdId: hold.id },
    body: releaseBody(hold),
  })

/** Asks for the code of this release, then sends it. */
async function releaseWithCode(who: Person, hold: Held, options?: CallOptions) {
  await verifyRelease(who, hold)
  return release(who, hold, options)
}

const reject = (who: Person, hold: ScreeningHold, options: CallOptions = {}) =>
  call('rejectHold', {
    cookie: who.cookie,
    params: { holdId: hold.id },
    body: { expectedVersion: hold.version, note: 'SUSPECTED_FRAUD' },
    ...options,
  })

const eventsOf = (hold: ScreeningHold) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, hold.subjectType),
        eq(outboxEvents.aggregateId, hold.subjectId)
      )
    )

const auditOf = (hold: ScreeningHold) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'screening_hold'),
        eq(auditLog.entityId, hold.id)
      )
    )
    .orderBy(auditLog.id)

/** The event a decision has to append, built by the seam itself. */
const expectedEvent = (hold: ScreeningHold, resolution: ScreeningResolution) =>
  screeningEvent({
    subject: { type: hold.subjectType, id: hold.subjectId },
    holdId: hold.id,
    resolution,
  })

describe('every role against every hold route', () => {
  // What each caller gets, spelled out. A change to who may do what has
  // to change this table too.
  const expected: Record<string, Record<Role | 'no role', number>> = {
    listHolds: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    getHold: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    // With a fresh code for the release, so step-up is not the answer
    releaseHold: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 403,
      'no role': 403,
    },
    rejectHold: {
      customer: 403,
      ops_reviewer: 200,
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

  it('covers every hold route', () => {
    expect(Object.keys(expected).sort()).toEqual(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/holds'))
        .map((contract) => contract.operationId)
        .sort()
    )
  })

  it.each(rows)('%s as %s: %i', async (operationId, role, status) => {
    const caller = await person(role === 'no role' ? [] : [role])
    const hold = await openTestHold(t)
    if (operationId === 'releaseHold') await verifyRelease(caller, hold)

    const response = await call(operationId, {
      cookie: caller.cookie,
      params: { holdId: hold.id },
      body:
        operationId === 'releaseHold'
          ? releaseBody(hold)
          : operationId === 'rejectHold'
            ? { expectedVersion: 1, note: 'OUTSIDE_POLICY' }
            : undefined,
    })

    expect(response.status).toBe(status)
    if (status === 403) {
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
    }
    // Read, or refused: the hold is as it was
    const decides =
      operationId === 'releaseHold' || operationId === 'rejectHold'
    if (!decides || status !== 200) {
      expect((await findHold(t.db, hold.id))?.state).toBe('open')
    }
  })

  it('asks no one for a code to read or to reject', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    for (const response of [
      await call('listHolds', { cookie: reviewer.cookie }),
      await call('getHold', {
        cookie: reviewer.cookie,
        params: { holdId: hold.id },
      }),
      await reject(reviewer, hold),
    ]) {
      expect(response.status).toBe(200)
    }
  })
})

describe('POST /api/ops/v1/holds/{holdId}/release', () => {
  it('releases: the hold, the move, the audit row and one event on the subject', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)

    const response = await releaseWithCode(reviewer, hold)

    expect(response.status).toBe(200)
    const body = (await response.json()) as Hold
    expect(body).toMatchObject({
      id: hold.id,
      state: 'released',
      version: 2,
      decision: {
        by: { id: reviewer.id, name: reviewer.name },
        at: clock.toISOString(),
        note: 'KNOWN_COUNTERPARTY',
        noteLabel: 'Known counterparty',
      },
      actions: {
        release: { allowed: false, reason: 'HOLD_DECIDED' },
        reject: { allowed: false, reason: 'HOLD_DECIDED' },
      },
    })
    expect(body.timeline.map((step) => [step.state, step.tone])).toEqual([
      ['open', 'done'],
      ['released', 'done'],
    ])
    expect(body.timeline[1].description).toBe(
      `Known counterparty. By ${reviewer.name}.`
    )

    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'released',
      decidedBy: reviewer.id,
      decidedAt: clock,
      note: 'KNOWN_COUNTERPARTY',
      version: 2,
    })
    const moves = await timelineOf(t.db, HOLD_AGGREGATE, hold.id)
    expect(moves.at(-1)).toMatchObject({
      fromState: 'open',
      toState: 'released',
      reason: 'KNOWN_COUNTERPARTY',
      actorType: 'operator',
      actorId: reviewer.id,
      requestId: response.headers.get('x-request-id'),
    })

    const audit = await auditOf(hold)
    expect(audit.map((row) => row.action)).toEqual([
      'compliance.hold.opened',
      'compliance.hold.released',
    ])
    expect(audit[1]).toMatchObject({
      severity: 'high',
      trigger: 'api',
      actorType: 'operator',
      actorId: reviewer.id,
      requestId: response.headers.get('x-request-id'),
      after: expect.objectContaining({
        state: 'released',
        note: 'KNOWN_COUNTERPARTY',
      }),
    })

    const expected = expectedEvent(hold, 'released')
    const events = await eventsOf(hold)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      aggregateType: hold.subjectType,
      aggregateId: hold.subjectId,
      type: expected.type,
      payload: expected.payload,
      eventId: eventIdFor(expected),
    })
    expect(expected.key).toBe(`hold:${hold.id}`)
    // One type for either decision, which the payload carries
    expect(events[0].type).toBe('transfer.screening.decided')
    expect(screeningEventPayload(events[0].payload)).toEqual({
      holdId: hold.id,
      resolution: 'released',
    })
  })

  it('is refused without a fresh code, and changes nothing', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)

    const response = await release(reviewer, hold)

    expect(response.status).toBe(403)
    expect(await problemOf(response)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:hold:release',
    })
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'open',
      version: 1,
    })
    expect(await eventsOf(hold)).toEqual([])
  })

  it('is refused once the code is five minutes old', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    await verifyRelease(reviewer, hold)
    clock = new Date(clock.getTime() + 300_000)
    const response = await release(reviewer, hold)
    expect((await problemOf(response)).code).toBe('STEP_UP_REQUIRED')
  })

  it('takes a code for the hold and the reason it was asked for, and for no other', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    const other = await openTestHold(t)
    await verifyRelease(reviewer, hold)

    for (const response of [
      await release(reviewer, other),
      await release(reviewer, hold, {
        body: { ...releaseBody(hold), note: 'FALSE_MATCH' },
      }),
    ]) {
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('STEP_UP_REQUIRED')
    }
    expect((await findHold(t.db, other.id))?.state).toBe('open')
    expect((await release(reviewer, hold)).status).toBe(200)
  })

  it('needs a note from its own list, before any code', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    for (const note of [undefined, 'Looks fine to me', 'SUSPECTED_FRAUD']) {
      const response = await release(reviewer, hold, {
        body: { expectedVersion: 1, note },
      })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).errors?.[0].path).toBe('note')
    }
    expect((await findHold(t.db, hold.id))?.state).toBe('open')
    expect(await eventsOf(hold)).toEqual([])
  })

  it('runs a repeated request once, and appends nothing more', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    const key = crypto.randomUUID()

    const first = await releaseWithCode(reviewer, hold, { key })
    const again = await release(reviewer, hold, { key })

    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(await eventsOf(hold)).toHaveLength(1)
    expect(await auditOf(hold)).toHaveLength(2)
    expect(await timelineOf(t.db, HOLD_AGGREGATE, hold.id)).toHaveLength(2)
  })

  it('refuses an old copy with STALE_RECORD, and changes nothing', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    // Someone else's change, made since the person loaded it
    await t.db
      .update(screeningHolds)
      .set({ details: { added: 'later' } })
      .where(eq(screeningHolds.id, hold.id))

    const response = await releaseWithCode(reviewer, hold)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'STALE_RECORD',
      detail: expect.stringContaining('Reload'),
    })
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'open',
      version: 2,
    })
    expect(await eventsOf(hold)).toEqual([])
  })

  it('refuses a hold that was decided, with a code of its own', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    await reject(reviewer, hold)
    const decided = (await findHold(t.db, hold.id))!

    // With the version the person sees now, so it is not about a copy
    for (const response of [
      await releaseWithCode(reviewer, decided),
      await reject(reviewer, decided),
    ]) {
      expect(response.status).toBe(409)
      expect(await problemOf(response)).toMatchObject({
        code: 'HOLD_DECIDED',
        detail: 'This hold was rejected already. A hold is decided once.',
      })
    }
    expect(await eventsOf(hold)).toHaveLength(1)
    expect((await findHold(t.db, hold.id))?.state).toBe('rejected')
  })

  it('refuses a hold whose decision the outbox has already, and changes nothing', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    // The one event of this hold is stored, while its row says open
    await append(t.db, expectedEvent(hold, 'rejected'))

    const response = await releaseWithCode(reviewer, hold)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({ code: 'HOLD_DECIDED' })
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'open',
      version: 1,
    })
    const events = await eventsOf(hold)
    expect(events).toHaveLength(1)
    expect(screeningEventPayload(events[0].payload).resolution).toBe('rejected')
  })

  it('answers an old copy of a decided hold with STALE_RECORD first', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    await releaseWithCode(reviewer, hold)

    const response = await reject(reviewer, hold)
    expect((await problemOf(response)).code).toBe('STALE_RECORD')
  })

  it('answers 404 to the customer the hold is about, even with every permission and an old copy', async () => {
    const both = await person(['ops_admin', 'customer'])
    const customer = await customerOfUser(t.db, both.id)
    const hold = await openTestHold(t, { customerId: customer!.id })

    // The same answer as for an id that names no hold, so it says
    // nothing about the hold, not even a stale version or a decision
    const stale = { ...hold, version: 7 } as ScreeningHold
    for (const response of [
      await releaseWithCode(both, hold),
      await reject(both, hold),
      await releaseWithCode(both, stale),
      await reject(both, stale),
    ]) {
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'open',
      version: 1,
    })
    expect(await eventsOf(hold)).toEqual([])

    // Someone else can
    const other = await person(['ops_reviewer'])
    expect((await releaseWithCode(other, hold)).status).toBe(200)

    // Decided, and still not a word to the person it is about
    for (const response of [
      await releaseWithCode(both, hold),
      await reject(both, hold),
    ]) {
      expect(response.status).toBe(404)
    }
  })

  it('answers 404 for a hold that does not exist, and 422 for an id that is not one', async () => {
    const reviewer = await person(['ops_reviewer'])
    const missing = await releaseWithCode(reviewer, {
      id: crypto.randomUUID(),
      version: 1,
    })
    expect(missing.status).toBe(404)
    expect((await problemOf(missing)).code).toBe('NOT_FOUND')

    const malformed = await call('releaseHold', {
      cookie: reviewer.cookie,
      params: { holdId: 'not-a-uuid' },
      body: releaseBody({ id: 'not-a-uuid', version: 1 }),
    })
    expect(malformed.status).toBe(422)
    expect((await problemOf(malformed)).errors?.[0].path).toBe('holdId')
  })
})

describe('a release that needs a second person', () => {
  beforeEach(() => {
    secondApprovalFrom = '0'
  })
  afterEach(() => {
    secondApprovalFrom = null
  })

  /** Morgan approves a request with a code for it. */
  async function approve(morgan: Person, approvalId: string) {
    const params = { approvalId }
    const body = { expectedVersion: 1 }
    await verify(morgan, 'ops:approval:decide', { params, body })
    return call('approveApproval', { cookie: morgan.cookie, params, body })
  }

  it('carries the reason of the person who asked, from the request to the decision', async () => {
    const riley = await person(['ops_reviewer'])
    const morgan = await person(['ops_admin'])
    const hold = await openTestHold(t)
    const asked = await releaseWithCode(riley, hold)
    expect(asked.status).toBe(202)
    const { approval } = (await asked.json()) as Hold
    const params = { approvalId: approval.pending!.id }
    // Asked for, with why, and not done
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'open',
      note: null,
    })
    const request = await call('getApproval', {
      cookie: morgan.cookie,
      params,
    })
    expect(await request.json()).toMatchObject({
      noteLabel: 'Known counterparty',
    })

    expect((await approve(morgan, params.approvalId)).status).toBe(200)
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'released',
      decidedBy: morgan.id,
      note: 'KNOWN_COUNTERPARTY',
    })
    const people = { approvalId: params.approvalId, requestedBy: riley.id }
    const moves = await timelineOf(t.db, HOLD_AGGREGATE, hold.id)
    expect(moves.at(-1)).toMatchObject({
      reason: 'KNOWN_COUNTERPARTY',
      actorId: morgan.id,
      detail: people,
    })
    const audit = await auditOf(hold)
    expect(audit.at(-1)).toMatchObject({
      action: 'compliance.hold.released',
      actorId: morgan.id,
      after: expect.objectContaining({ note: 'KNOWN_COUNTERPARTY', ...people }),
    })
    const page = await call('getHold', {
      cookie: morgan.cookie,
      params: { holdId: hold.id },
    })
    const { decision, timeline } = (await page.json()) as Hold
    expect(decision?.noteLabel).toBe('Known counterparty')
    expect(timeline.at(-1)?.description).toMatch(/^Known counterparty\. /)
    expect(timeline.at(-1)?.description).toContain(riley.name)
  })

  it('still goes through when it was asked for before a release said why', async () => {
    const riley = await person(['ops_reviewer'])
    const morgan = await person(['ops_admin'])
    const hold = await openTestHold(t)
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.id, hold.customerId))
    // As the version before filed it
    const asked = await withTx(t.db, (tx) =>
      fileApproval(tx, {
        ask: { action: 'hold.release', payload: { direction: 'out' } },
        subject: {
          id: hold.id,
          version: hold.version,
          aboutUserId: customer.userId,
          money: hold,
        },
        requestedBy: riley.id,
        now: clock,
      })
    )

    expect((await approve(morgan, asked.id)).status).toBe(200)
    expect(await findHold(t.db, hold.id)).toMatchObject({
      state: 'released',
      note: null,
    })
  })
})

describe('the audit trail of a decision', () => {
  it('answers an admin with the decision in the trail, once, and a reviewer with none', async () => {
    const admin = await person(['ops_admin'])
    const hold = await openTestHold(t)
    const response = await reject(admin, hold)
    expect(response.status).toBe(200)
    const { auditTrail } = (await response.json()) as Hold
    expect(auditTrail?.entries.map((entry) => entry.action)).toEqual([
      'compliance.hold.opened',
      'compliance.hold.rejected',
    ])
    expect(auditTrail?.entries[1]).toMatchObject({
      actor: { type: 'operator', id: admin.id, name: admin.name },
      severity: 'high',
    })

    const reviewer = await person(['ops_reviewer'])
    const other = await openTestHold(t)
    const answer = await reject(reviewer, other)
    expect(answer.status).toBe(200)
    expect(((await answer.json()) as Hold).auditTrail).toBeNull()
  })
})

describe('POST /api/ops/v1/holds/{holdId}/reject', () => {
  it('rejects: the note, the move, the audit row and one event on the subject', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)

    const response = await reject(reviewer, hold)

    expect(response.status).toBe(200)
    const body = (await response.json()) as Hold
    expect(body).toMatchObject({
      state: 'rejected',
      version: 2,
      decision: {
        by: { id: reviewer.id },
        note: 'SUSPECTED_FRAUD',
        noteLabel: 'Suspected fraud',
      },
    })
    expect(body.timeline.at(-1)).toMatchObject({
      state: 'rejected',
      title: 'Rejected',
      description: `Suspected fraud. By ${reviewer.name}.`,
      tone: 'failed',
    })

    const moves = await timelineOf(t.db, HOLD_AGGREGATE, hold.id)
    expect(moves.at(-1)).toMatchObject({
      toState: 'rejected',
      reason: 'SUSPECTED_FRAUD',
    })
    const audit = await auditOf(hold)
    expect(audit[1]).toMatchObject({
      action: 'compliance.hold.rejected',
      severity: 'high',
      actorId: reviewer.id,
      after: { state: 'rejected', note: 'SUSPECTED_FRAUD' },
    })

    const expected = expectedEvent(hold, 'rejected')
    const events = await eventsOf(hold)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: expected.type,
      payload: expected.payload,
      eventId: eventIdFor(expected),
    })
    expect(events[0].type).toBe('transfer.screening.decided')
    expect(screeningEventPayload(events[0].payload)).toEqual({
      holdId: hold.id,
      resolution: 'rejected',
    })
  })

  it('needs a note from the list', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    for (const body of [
      { expectedVersion: 1 },
      { expectedVersion: 1, note: 'Looks wrong to me' },
      { expectedVersion: 0, note: 'OUTSIDE_POLICY' },
      // A rejection would give the money of a true match back
      { expectedVersion: 1, note: 'CONFIRMED_MATCH' },
    ]) {
      const response = await reject(reviewer, hold, { body })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    }
    expect((await findHold(t.db, hold.id))?.state).toBe('open')
  })

  it('still reads a confirmed match that was rejected before', async () => {
    const admin = await person(['ops_admin'])
    const hold = await openTestHold(t)
    const note = 'CONFIRMED_MATCH'
    const actor = { type: 'operator', id: admin.id } as const
    // As the version before wrote it
    await withTx(t.db, async (tx) => {
      await tx
        .update(screeningHolds)
        .set({ state: 'rejected', decidedBy: admin.id, decidedAt: clock, note })
        .where(eq(screeningHolds.id, hold.id))
      await recordTransition(tx, {
        aggregateType: HOLD_AGGREGATE,
        aggregateId: hold.id,
        from: 'open',
        to: 'rejected',
        reason: note,
        actor,
      })
      await writeAudit(tx, {
        actor,
        action: 'compliance.hold.rejected',
        entity: { type: 'screening_hold', id: hold.id },
        severity: 'high',
        trigger: 'api',
        after: { state: 'rejected', note },
      })
    })

    const response = await call('getHold', {
      cookie: admin.cookie,
      params: { holdId: hold.id },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as Hold
    const noteLabel = 'The check was right: a confirmed match'
    expect(body.decision).toMatchObject({ note, noteLabel })
    expect(body.timeline.at(-1)?.description).toBe(
      `${noteLabel}. By ${admin.name}.`
    )
    expect(body.auditTrail?.entries.at(-1)).toMatchObject({
      changes: [{ field: 'state' }, { field: 'note', after: note }],
    })
  })

  it("looks at the person's roles again once it holds the row", async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)

    // An admin takes the role away while the request waits for the row.
    // The request passed the check made before its transaction began.
    let settled = false
    const { request } = await withTx(t.db, async (tx) => {
      await lockHold(tx, hold.id)
      await setRoles(tx, { userId: reviewer.id, roles: [], grantedBy: 'x' })
      const request = reject(reviewer, hold).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      // In an object, so the transaction does not wait for the request
      return { request }
    })

    const response = await request
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect((await findHold(t.db, hold.id))?.state).toBe('open')
    expect(await eventsOf(hold)).toEqual([])
  })

  it('runs a repeated request once', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    const key = crypto.randomUUID()
    await reject(reviewer, hold, { key })
    const again = await reject(reviewer, hold, { key })
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await eventsOf(hold)).toHaveLength(1)
  })
})

describe('two people deciding one hold at the same moment', () => {
  it('let exactly one decision through, with one event, whichever way', async () => {
    for (let round = 0; round < 5; round += 1) {
      const riley = await person(['ops_reviewer'])
      const morgan = await person(['ops_admin'])
      const hold = await openTestHold(t)
      await verifyRelease(riley, hold)

      const responses = await Promise.all([
        release(riley, hold),
        reject(morgan, hold),
      ])

      const statuses = responses.map((response) => response.status)
      expect(statuses.filter((status) => status === 200)).toHaveLength(1)
      const loser = responses.find((response) => response.status !== 200)!
      expect(loser.status).toBe(409)
      expect(['STALE_RECORD', 'HOLD_DECIDED']).toContain(
        (await problemOf(loser)).code
      )

      const decided = (await findHold(t.db, hold.id))!
      expect(decided.version).toBe(2)
      expect(await timelineOf(t.db, HOLD_AGGREGATE, hold.id)).toHaveLength(2)
      const expected = expectedEvent(
        hold,
        decided.state === 'released' ? 'released' : 'rejected'
      )
      const events = await eventsOf(hold)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        type: expected.type,
        payload: expected.payload,
      })
    }
  })
})

describe('GET /api/ops/v1/holds/{holdId}', () => {
  it('reads the hold and its moves at one moment, so they never disagree', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    const calls = snapshot.calls
    // Someone rejects the hold once the read has begun
    snapshot.before = () =>
      withTx(t.db, async (tx) =>
        decideHold(tx, {
          hold: (await lockHold(tx, hold.id))!,
          action: 'reject',
          note: 'OUTSIDE_POLICY',
          actorId: 'user_morgan',
          at: new Date(),
        })
      )
    const read = () =>
      call('getHold', { cookie: reviewer.cookie, params: { holdId: hold.id } })

    const during = (await (await read()).json()) as Hold

    expect(snapshot.calls).toBe(calls + 1)
    expect(snapshot.before).toBeUndefined()
    // The hold as it was when the read began, with the moves it had then
    expect(during).toMatchObject({ state: 'open', version: 1, decision: null })
    expect(during.timeline.map((step) => step.state)).toEqual(['open'])

    const after = (await (await read()).json()) as Hold
    expect(after).toMatchObject({ state: 'rejected', version: 2 })
    expect(after.timeline.map((step) => step.state)).toEqual([
      'open',
      'rejected',
    ])
  })

  it('shows the snapshot, the customer, the moves and the gate for the caller', async () => {
    const jordan = await person(['customer'])
    const customer = (await customerOfUser(t.db, jordan.id))!
    const hold = await openTestHold(t, {
      customerId: customer.id,
      request: {
        counterparty: {
          kind: 'bank_account',
          reference: '021000021-9900004321',
        },
      },
    })
    const auditor = await person(['auditor'])

    const response = await call('getHold', {
      cookie: auditor.cookie,
      params: { holdId: hold.id },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      id: hold.id,
      state: 'open',
      reason: 'SCREENING_AMOUNT_LIMIT',
      reasonLabel: 'Over the review limit',
      reasonMeaning: expect.stringContaining('review limit'),
      subject: { type: 'transfer', id: hold.subjectId },
      customerId: customer.id,
      direction: 'out',
      asset: 'USD',
      amount: '7500.00',
      counterparty: { kind: 'bank_account', reference: '021000...4321' },
      openedAt: hold.createdAt.toISOString(),
      decidedAt: null,
      version: 1,
      // The provider was asked as well, and found nothing
      providerReference: expect.stringMatching(/^mock_scr_/),
      details: {
        rule: 'review_limit',
        limit: '5000.00',
        provider: { outcome: 'clear' },
      },
      declared: null,
      customer: {
        id: customer.id,
        userId: jordan.id,
        name: jordan.name,
        email: `${jordan.id}@example.org`,
        businessName: null,
        status: 'active',
        verified: false,
      },
      decision: null,
      approval: { needed: false, because: null, pending: null },
      timeline: [
        {
          id: expect.any(String),
          state: 'open',
          at: expect.any(String),
          title: 'Held for review',
          description: 'Over the review limit.',
          tone: 'attention',
        },
      ],
      actions: {
        release: {
          allowed: false,
          reason: 'HOLD_DECIDE_NOT_PERMITTED',
          message: 'Your role can look at holds but cannot decide them.',
        },
        reject: {
          allowed: false,
          reason: 'HOLD_DECIDE_NOT_PERMITTED',
          message: 'Your role can look at holds but cannot decide them.',
        },
      },
      // An auditor reads the audit log: the one row of the opening
      auditTrail: {
        entries: [
          {
            id: expect.any(String),
            at: expect.any(String),
            actor: { type: 'system', id: null, name: null },
            action: 'compliance.hold.opened',
            severity: 'medium',
            trigger: 'system',
            requestId: null,
            changes: expect.arrayContaining([
              {
                field: 'state',
                label: 'State',
                before: null,
                after: 'open',
              },
            ]),
          },
        ],
        truncated: false,
      },
    })
  })

  it("sends the details through an allow list, never a provider's words or a failed call's text", async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    await t.db
      .update(screeningHolds)
      .set({
        details: {
          rule: 'review_limit',
          limit: '5000.00',
          internal: 'kept back',
          provider: {
            matched: 'counterparty',
            listedAs: 'Example Giveaway',
            list: 'fraud_reports',
            score: 87,
            hits: [{ list: 'Demo watch list', score: '0.91', note: 'hidden' }],
            error: 'PROVIDER_INVALID_REQUEST',
            outcome: 'clear',
            // What the provider said, and the text of a failed call
            providerReason:
              'Upstream said: account 9900004321 belongs to J. Doe',
            message: 'Upstream said: account 9900004321 is closed',
            raw: { body: 'anything' },
          },
        },
      })
      .where(eq(screeningHolds.id, hold.id))

    const response = await call('getHold', {
      cookie: reviewer.cookie,
      params: { holdId: hold.id },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { details: unknown }
    expect(body.details).toEqual({
      rule: 'review_limit',
      limit: '5000.00',
      provider: {
        matched: 'counterparty',
        listedAs: 'Example Giveaway',
        list: 'fraud_reports',
        score: 87,
        hits: [{ list: 'Demo watch list', score: '0.91' }],
        error: 'PROVIDER_INVALID_REQUEST',
        outcome: 'clear',
      },
    })
    const text = JSON.stringify(body)
    expect(text).not.toContain('9900004321')
    expect(text).not.toContain('kept back')
    expect(text).not.toContain('hidden')
  })

  it('sends the audit trail only to the roles that read the audit log', async () => {
    const hold = await openTestHold(t)
    const trailOf = async (roles: Role[]) => {
      const caller = await person(roles)
      const response = await call('getHold', {
        cookie: caller.cookie,
        params: { holdId: hold.id },
      })
      expect(response.status).toBe(200)
      return ((await response.json()) as Hold).auditTrail
    }

    expect(await trailOf(['ops_reviewer'])).toBeNull()
    expect((await trailOf(['ops_admin']))?.entries).toHaveLength(1)
    expect((await trailOf(['auditor']))?.entries).toHaveLength(1)
  })

  it('names the customer and the people who acted in one call to the sign-in provider', async () => {
    const reviewer = await person(['ops_reviewer'])
    const hold = await openTestHold(t)
    const find = vi.spyOn(testAuth.adapter.users, 'find')
    const findMany = vi.spyOn(testAuth.adapter.users, 'findMany')
    try {
      const response = await call('getHold', {
        cookie: reviewer.cookie,
        params: { holdId: hold.id },
      })
      expect(response.status).toBe(200)
      expect(find).not.toHaveBeenCalled()
      expect(findMany).toHaveBeenCalledTimes(1)
    } finally {
      find.mockRestore()
      findMany.mockRestore()
    }
  })

  it('opens the actions to a reviewer who is a customer, on a hold about someone else', async () => {
    const both = await person(['ops_reviewer', 'customer'])
    const other = await openTestHold(t)

    const response = await call('getHold', {
      cookie: both.cookie,
      params: { holdId: other.id },
    })

    expect(response.status).toBe(200)
    expect(((await response.json()) as Hold).actions).toEqual({
      release: { allowed: true },
      reject: { allowed: true },
    })
  })

  it('answers 404 for a hold that does not exist', async () => {
    const reviewer = await person(['ops_reviewer'])
    const response = await call('getHold', {
      cookie: reviewer.cookie,
      params: { holdId: crypto.randomUUID() },
    })
    expect(response.status).toBe(404)
  })
})

describe('whose wallet a held send goes to', () => {
  const NAME = 'Sam Rivers'
  type Finding = Pick<Hold, 'reason' | 'details' | 'declared'>

  /** A send to a watched address, which the customer said is Sam's. */
  async function watchedSend() {
    const customer = await createTestCustomer(t)
    await fundTestAcusd(t, customer.id, 100_00n)
    const actor = { type: 'system' } as const
    const address = '0xbad0000000000000000000000000000000000001'
    const { transfer } = await withTx(t.db, async (tx) => {
      const destination = await addDestination(tx, {
        customerId: customer.id,
        label: 'Sam',
        address,
        details: {
          heldBy: 'provider',
          providerId: 'harbor_demo_exchange',
          recipient: 'other',
          recipientName: NAME,
        },
        actor,
        now: clock,
        coolOffHours: 0,
      })
      return createWithdrawal(tx, {
        customerId: customer.id,
        amount: 25_000000n,
        destinationId: destination.id,
        actor,
        trigger: 'system',
        now: clock,
      })
    })
    return openTestHold(t, {
      customerId: customer.id,
      request: {
        subject: { type: 'transfer', id: transfer.id },
        asset: 'ACUSD',
        amount: 25_000000n,
        counterparty: { kind: 'chain_address', reference: address },
      },
    })
  }

  const declared = {
    heldBy: 'provider',
    providerName: 'Harbor Demo Exchange',
    recipient: 'other',
  }

  it('is there with what the list says, and names another person only to who may read the name', async () => {
    const hold = await watchedSend()
    const findingFor = async (roles: Role[]) => {
      const { cookie } = await person(roles)
      const response = await call('getHold', {
        cookie,
        params: { holdId: hold.id },
      })
      return (await response.json()) as Finding
    }

    const finding = await findingFor(['ops_reviewer'])
    expect(finding).toMatchObject({
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
      details: {
        provider: { list: 'fraud_reports', listedAs: 'Example Giveaway' },
      },
      declared: { ...declared, recipientName: NAME },
    })
    // As on the page of the Travel Rule record
    expect((await findingFor(['auditor'])).declared).toEqual({
      ...declared,
      recipientName: null,
    })
  })

  it('is on the request for a second person too, and the name is in nothing that is kept', async () => {
    secondApprovalFrom = '0'
    try {
      const riley = await person(['ops_reviewer'])
      const morgan = await person(['ops_admin'])
      const hold = await watchedSend()
      const asked = await releaseWithCode(riley, hold)
      expect(asked.status).toBe(202)
      const answer = (await asked.json()) as Hold
      expect(answer.declared).toEqual({ ...declared, recipientName: null })

      const params = { approvalId: answer.approval.pending!.id }
      const read = await call('getApproval', { cookie: morgan.cookie, params })
      const request = (await read.json()) as { hold: Finding | null }
      expect(request.hold).toMatchObject({
        reason: 'SCREENING_COUNTERPARTY_WATCHED',
        reasonLabel: 'Watched counterparty',
        details: { provider: { listedAs: 'Example Giveaway' } },
        declared: { ...declared, recipientName: NAME },
      })

      const body = { expectedVersion: 1 }
      await verify(morgan, 'ops:approval:decide', { params, body })
      const approved = await call('approveApproval', {
        cookie: morgan.cookie,
        params,
        body,
      })
      expect(approved.status).toBe(200)
      expect(await approved.json()).toMatchObject({
        hold: { declared: { ...declared, recipientName: null } },
      })

      // The log, and the answers of writes that are kept for a replay
      for (const table of [auditLog, idempotencyRecords, outboxEvents]) {
        const rows = await t.db.select().from(table)
        expect(rows.length).toBeGreaterThan(0)
        const text = JSON.stringify(rows, (_, value: unknown) =>
          typeof value === 'bigint' ? String(value) : value
        )
        expect(text).not.toContain(NAME)
      }
    } finally {
      secondApprovalFrom = null
    }
  })
})

describe('the customer a hold is about', () => {
  // A member of staff who is also a customer never sees a hold about
  // their own money in ops: not its reason, its meaning, what the
  // provider said or its reference. The same for every role.
  const STAFF_ROLES = ['ops_reviewer', 'ops_admin', 'auditor'] as const

  /** A member of staff who is also a customer, and holds about them. */
  async function subjectOfHolds(role: (typeof STAFF_ROLES)[number]) {
    const both = await person([role, 'customer'])
    const customer = (await customerOfUser(t.db, both.id))!
    const open = await openTestHold(t, { customerId: customer.id })
    const decided = await openTestHold(t, { customerId: customer.id })
    expect((await reject(await person(['ops_reviewer']), decided)).status).toBe(
      200
    )
    return { both, open, decided }
  }

  /** A problem without the id of its request, which differs every time. */
  const withoutRequestId = (problem: Problem) =>
    Object.fromEntries(
      Object.entries(problem).filter(([key]) => key !== 'requestId')
    )

  /** Every hold of a list the caller can see, page after page. */
  async function everyHoldIn(who: Person, state: string) {
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const response = await call('listHolds', {
        cookie: who.cookie,
        query: { state, limit: '100', ...(cursor ? { cursor } : {}) },
      })
      expect(response.status).toBe(200)
      const page = (await response.json()) as {
        holds: HoldSummary[]
        nextCursor: string | null
      }
      seen.push(...page.holds.map((hold) => hold.id))
      cursor = page.nextCursor
    } while (cursor)
    return seen
  }

  it.each(STAFF_ROLES)(
    'gets the answer for a hold that does not exist, as %s',
    async (role) => {
      const { both, open, decided } = await subjectOfHolds(role)
      const missing = await problemOf(
        await call('getHold', {
          cookie: both.cookie,
          params: { holdId: crypto.randomUUID() },
        })
      )

      for (const hold of [open, decided]) {
        const response = await call('getHold', {
          cookie: both.cookie,
          params: { holdId: hold.id },
        })
        const text = await response.clone().text()

        expect(response.status).toBe(404)
        expect(withoutRequestId(await problemOf(response))).toEqual(
          withoutRequestId(missing)
        )
        for (const secret of [
          hold.reason,
          'review limit',
          'mock_scr_',
          'review_limit',
        ]) {
          expect(text).not.toContain(secret)
        }
      }
    }
  )

  it.each(STAFF_ROLES)(
    'finds no hold about themselves in any list, as %s',
    async (role) => {
      const { both, open, decided } = await subjectOfHolds(role)
      const other = await openTestHold(t)

      const openList = await everyHoldIn(both, 'open')
      expect(openList).toContain(other.id)
      expect(openList).not.toContain(open.id)
      for (const state of ['decided', 'rejected']) {
        expect(await everyHoldIn(both, state)).not.toContain(decided.id)
      }

      // Everyone else in ops sees both
      const reviewer = await person(['ops_reviewer'])
      expect(await everyHoldIn(reviewer, 'open')).toContain(open.id)
      expect(await everyHoldIn(reviewer, 'decided')).toContain(decided.id)
      const read = await call('getHold', {
        cookie: reviewer.cookie,
        params: { holdId: open.id },
      })
      expect(read.status).toBe(200)
    }
  )
})

describe('GET /api/ops/v1/holds', () => {
  // A database of its own, so the order of every hold is known
  let own: TestDb
  let reviewer: Person
  const opened: ScreeningHold[] = []

  beforeAll(async () => {
    own = await createTestDb({ poolMax: 10 })
    const ownAuth = createTestAuth(own)
    setRouteRuntime({
      databaseConfigured: true,
      db: own.db,
      auth: ownAuth.adapter,
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    const user = await createTestUser(ownAuth, own)
    await withTx(own.db, (tx) =>
      setRoles(tx, { userId: user.id, roles: ['ops_reviewer'], grantedBy: 'x' })
    )
    reviewer = {
      id: user.id,
      name: user.name,
      totpSecret: '',
      cookie: await signIn(ownAuth, user),
    }
    for (let i = 0; i < 7; i += 1) opened.push(await openTestHold(own))
    // Two of them decided, the later one last
    for (const [index, state] of [
      [1, 'released'],
      [4, 'rejected'],
    ] as const) {
      await own.db
        .update(screeningHolds)
        .set({
          state,
          decidedBy: user.id,
          decidedAt: new Date(Date.now() + index * 1000),
          note: state === 'rejected' ? 'OUTSIDE_POLICY' : null,
        })
        .where(eq(screeningHolds.id, opened[index].id))
    }
  })

  afterAll(async () => {
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: testAuth.adapter,
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    await own.close()
  })

  const page = async (query: Record<string, string> = {}) => {
    const response = await call('listHolds', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status).toBe(200)
    return (await response.json()) as {
      holds: HoldSummary[]
      nextCursor: string | null
    }
  }

  const ids = (holds: { id: string }[]) => holds.map((hold) => hold.id)

  it('lists the open holds, oldest first', async () => {
    const { holds, nextCursor } = await page()
    expect(ids(holds)).toEqual(ids([0, 2, 3, 5, 6].map((i) => opened[i])))
    expect(nextCursor).toBeNull()
    expect(holds[0]).toEqual({
      id: opened[0].id,
      state: 'open',
      reason: 'SCREENING_AMOUNT_LIMIT',
      reasonLabel: 'Over the review limit',
      subject: { type: 'transfer', id: opened[0].subjectId },
      customerId: opened[0].customerId,
      customerName: expect.any(String),
      direction: 'out',
      asset: 'USD',
      amount: '7500.00',
      counterparty: { kind: 'bank_account', reference: '****4321' },
      openedAt: opened[0].createdAt.toISOString(),
      decidedAt: null,
      version: 1,
    })
  })

  it('walks the open holds a page at a time, each once', async () => {
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const next = await page({ limit: '2', ...(cursor ? { cursor } : {}) })
      seen.push(...ids(next.holds))
      cursor = next.nextCursor
      pages += 1
    } while (cursor)
    expect(pages).toBe(3)
    expect(seen).toEqual(ids([0, 2, 3, 5, 6].map((i) => opened[i])))
  })

  it('lists decided holds, newest decision first, and each state alone', async () => {
    expect(ids((await page({ state: 'decided' })).holds)).toEqual([
      opened[4].id,
      opened[1].id,
    ])
    expect(ids((await page({ state: 'released' })).holds)).toEqual([
      opened[1].id,
    ])
    expect(ids((await page({ state: 'rejected' })).holds)).toEqual([
      opened[4].id,
    ])

    const first = await page({ state: 'decided', limit: '1' })
    expect(ids(first.holds)).toEqual([opened[4].id])
    const second = await page({
      state: 'decided',
      limit: '1',
      cursor: first.nextCursor!,
    })
    expect(ids(second.holds)).toEqual([opened[1].id])
    expect(second.nextCursor).toBeNull()
  })

  it.each([
    ['text that is not a cursor', 'not-a-cursor'],
    [
      'a cursor of another list',
      encodeHoldCursor({
        filter: 'decided',
        at: new Date().toISOString(),
        id: crypto.randomUUID(),
      }),
    ],
    [
      'a cursor with an id that is not one',
      encodeHoldCursor({
        filter: 'open',
        at: new Date().toISOString(),
        id: "x' OR 1=1",
      }),
    ],
    // Times JavaScript reads and Postgres does not, which used to reach
    // the query and answer 500
    ...[
      '-271821-04-20T00:00:00.000Z',
      '+275760-09-13T00:00:00.000Z',
      '0000-01-01T00:00:00.000Z',
    ].map((at) => [
      `a crafted cursor at ${at}`,
      Buffer.from(JSON.stringify(['open', at, crypto.randomUUID()])).toString(
        'base64url'
      ),
    ]),
  ])('refuses %s', async (_, cursor) => {
    const response = await call('listHolds', {
      cookie: reviewer.cookie,
      query: { cursor },
    })
    expect(response.status).toBe(422)
    expect((await problemOf(response)).errors?.[0].path).toBe('cursor')
  })

  it.each<Record<string, string>>([
    { state: 'held' },
    { limit: '0' },
    { limit: '101' },
  ])('refuses %j', async (query) => {
    const response = await call('listHolds', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status).toBe(422)
  })
})

describe('GET /api/ops/v1/holds: by reason', () => {
  // A database of its own, so the holds of each reason are known
  let own: TestDb
  let reviewer: Person
  const byLimit: ScreeningHold[] = []
  const byProvider: ScreeningHold[] = []

  beforeAll(async () => {
    own = await createTestDb({ poolMax: 10 })
    const ownAuth = createTestAuth(own)
    setRouteRuntime({
      databaseConfigured: true,
      db: own.db,
      auth: ownAuth.adapter,
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    const user = await createTestUser(ownAuth, own)
    await withTx(own.db, (tx) =>
      setRoles(tx, { userId: user.id, roles: ['ops_reviewer'], grantedBy: 'x' })
    )
    reviewer = {
      id: user.id,
      name: user.name,
      totpSecret: '',
      cookie: await signIn(ownAuth, user),
    }
    // Over the review limit, and under it with an amount the mock
    // provider asks a person to look at
    for (let i = 0; i < 2; i += 1) {
      byLimit.push(await openTestHold(own))
      byProvider.push(await openTestHold(own, { request: { amount: 250_66n } }))
    }
    byProvider.push(await openTestHold(own, { request: { amount: 300_66n } }))
    await own.db
      .update(screeningHolds)
      .set({
        state: 'rejected',
        decidedBy: user.id,
        decidedAt: new Date(),
        note: 'OUTSIDE_POLICY',
      })
      .where(eq(screeningHolds.id, byProvider[2].id))
  })

  afterAll(async () => {
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: testAuth.adapter,
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    await own.close()
  })

  const page = async (query: Record<string, string> = {}) => {
    const response = await call('listHolds', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status, JSON.stringify(query)).toBe(200)
    return (await response.json()) as {
      holds: HoldSummary[]
      nextCursor: string | null
    }
  }
  const ids = (holds: { id: string }[]) => holds.map((hold) => hold.id)

  it('opened the holds for the reasons the test needs', () => {
    expect(byLimit.map((hold) => hold.reason)).toEqual([
      'SCREENING_AMOUNT_LIMIT',
      'SCREENING_AMOUNT_LIMIT',
    ])
    expect(byProvider.map((hold) => hold.reason)).toEqual([
      'SCREENING_PROVIDER_REVIEW',
      'SCREENING_PROVIDER_REVIEW',
      'SCREENING_PROVIDER_REVIEW',
    ])
  })

  it('narrows the list to one reason, with the state', async () => {
    expect(ids((await page()).holds)).toHaveLength(4)
    expect(
      ids((await page({ reason: 'SCREENING_PROVIDER_REVIEW' })).holds)
    ).toEqual(ids(byProvider.slice(0, 2)))
    expect(
      ids((await page({ reason: 'SCREENING_AMOUNT_LIMIT' })).holds)
    ).toEqual(ids(byLimit))
    expect(
      ids(
        (await page({ reason: 'SCREENING_PROVIDER_REVIEW', state: 'decided' }))
          .holds
      )
    ).toEqual([byProvider[2].id])
    expect(
      (await page({ reason: 'SCREENING_AMOUNT_LIMIT', state: 'decided' })).holds
    ).toEqual([])
    expect((await page({ reason: 'SCREENING_CHECK_FAILED' })).holds).toEqual([])
  })

  it('walks one reason a page at a time, each once', async () => {
    const reason = 'SCREENING_AMOUNT_LIMIT'
    const first = await page({ reason, limit: '1' })
    expect(ids(first.holds)).toEqual([byLimit[0].id])
    const second = await page({
      reason,
      limit: '1',
      cursor: first.nextCursor!,
    })
    expect(ids(second.holds)).toEqual([byLimit[1].id])
    expect(second.nextCursor).toBeNull()
  })

  it('refuses a cursor of the same state without the reason, and a reason it does not know', async () => {
    const withoutReason = await page({ limit: '1' })
    const queries: Record<string, string>[] = [
      { reason: 'SCREENING_AMOUNT_LIMIT', cursor: withoutReason.nextCursor! },
      { reason: 'NOT_A_REASON' },
    ]
    for (const query of queries) {
      const response = await call('listHolds', {
        cookie: reviewer.cookie,
        query,
      })
      expect(response.status, JSON.stringify(query)).toBe(422)
    }
  })
})
