import { and, asc, eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { ROLES, type Role } from '~domain/authz/roles'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { auditLog, outboxEvents, systemSwitches } from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { drain } from '~server/outbox/drain'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { outboxEventVersion } from '~server/outbox/ops-events'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { POST as verifyStepUp } from '../../../v1/step-up/verify/route'
import { PUT as setOutboxSwitch } from '../switches/[key]/route'
import { GET as listOutboxSwitches } from '../switches/route'
import { POST as requeueOutboxEvent } from './events/[eventId]/requeue/route'
import { GET as getOutboxEvent } from './events/[eventId]/route'
import { GET as listOutboxEvents } from './events/route'
import { GET as getOutboxSummary } from './summary/route'

// Whether a route starts background work once it has written. The
// real kick does nothing outside a request, so a call is what is seen.
const kick = vi.hoisted(() => ({ calls: 0 }))
vi.mock('~server/work/kick', () => ({
  kickBackgroundWork: () => {
    kick.calls += 1
    return false
  },
}))
beforeEach(() => {
  kick.calls = 0
})

// The outbox and switch routes of the ops console, called the way
// Next.js calls them, on a real database, with real sessions and real
// step-up. The events here are of type example.noop, which the app
// registers and which does nothing, on records with random ids.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type OutboxEvent = components['schemas']['OutboxEvent']
type OutboxSwitch = components['schemas']['OutboxSwitch']
type OutboxSummary = components['schemas']['OutboxSummary']
type OutboxEventSummary = components['schemas']['OutboxEventSummary']

const handlers: Record<string, Handler> = {
  getOutboxSummary,
  listOutboxEvents,
  getOutboxEvent,
  requeueOutboxEvent,
  listOutboxSwitches,
  setOutboxSwitch,
  verifyStepUp,
}

const NOOP = 'example.noop'
const NOOP_SWITCH = handlerPausedSwitch(NOOP)

let t: TestDb
let testAuth: TestAuth
let clock = new Date()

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

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = []): Promise<Person> {
  const totpSecret = `outbox-test-${crypto.randomUUID()}`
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
  const path = contract.path.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(options.params?.[name] ?? '')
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

/** Verifies for a scope through the API, with the next code. */
async function verify(
  who: Person,
  scope: string,
  /** What the code is for, where it covers one request. */
  request?: Pick<CallOptions, 'params' | 'body'>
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

/** An admin who has verified for the switches. */
async function verifiedAdmin() {
  const admin = await person(['ops_admin'])
  await verify(admin, 'ops:outbox:switch')
  return admin
}

type EventRow = typeof outboxEvents.$inferSelect

const rowOf = async (eventId: string): Promise<EventRow> => {
  const [row] = await t.db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.eventId, eventId))
  return row
}

/** A pending event on a record, of a type the app handles. */
async function pendingEvent(
  aggregateId: string = crypto.randomUUID(),
  key = 'first',
  aggregateType = 'transfer'
): Promise<EventRow> {
  const { eventId } = await append(t.db, {
    aggregateType,
    aggregateId,
    type: NOOP,
    key,
    payload: { orderId: aggregateId, amount: '987.65', attempt: 2 },
  })
  return rowOf(eventId)
}

/** An event that used every attempt, as the drain leaves it. */
async function deadEvent(aggregateId?: string): Promise<EventRow> {
  const event = await pendingEvent(aggregateId)
  const [dead] = await t.db
    .update(outboxEvents)
    .set({
      status: 'dead',
      attempts: 33,
      lastError:
        'error: division by zero [22012]; via Error: Failed query: select 1/0',
    })
    .where(eq(outboxEvents.eventId, event.eventId))
    .returning()
  // As the drain does when an event dies
  await t.db.insert(auditLog).values({
    actorType: 'system',
    action: 'outbox.event.dead',
    entityType: 'outbox_event',
    entityId: dead.eventId,
    severity: 'high',
    trigger: 'system',
    after: { status: 'dead', attempts: 33 },
  })
  return dead
}

/** Puts an event back, with a code for this event unless told otherwise. */
async function requeue(
  who: Person,
  event: EventRow,
  { hasCode = true, ...options }: CallOptions & { hasCode?: boolean } = {}
) {
  const request = {
    params: { eventId: event.eventId },
    body: {
      note: 'FIX_RELEASED',
      expectedVersion: outboxEventVersion(event, 33),
    } as unknown,
    ...options,
  }
  if (hasCode) {
    const { params, body } = request
    await verify(who, 'ops:outbox:requeue', { params, body })
  }
  return call('requeueOutboxEvent', { cookie: who.cookie, ...request })
}

const switchRow = async (key: string) => {
  const [row] = await t.db
    .select()
    .from(systemSwitches)
    .where(eq(systemSwitches.key, key))
  return row
}

const setSwitch = async (
  who: Person,
  key: string,
  value: boolean,
  options: CallOptions = {}
) =>
  call('setOutboxSwitch', {
    cookie: who.cookie,
    params: { key },
    body: {
      value,
      note: value ? 'HANDLERS_DOING_HARM' : 'CAUSE_FIXED',
      expectedVersion: (await switchRow(key))?.version ?? 0,
    },
    ...options,
  })

const auditOf = (entityId: string, action?: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityId, entityId),
        ...(action ? [eq(auditLog.action, action)] : [])
      )
    )
    .orderBy(asc(auditLog.id))

/** A registry with only the do-nothing handler, for drains here. */
const noop = createHandlerRegistry().register(NOOP, async () => {})
const runDrain = () =>
  drain(t.db, {
    budgetMs: 10_000,
    batchSize: 20,
    workerId: `test:${crypto.randomUUID()}`,
    handlers: noop,
  })

describe('every role against every outbox and switch route', () => {
  const reads = {
    customer: 403,
    ops_reviewer: 200,
    ops_admin: 200,
    auditor: 200,
    'no role': 403,
  }
  const writes = {
    customer: 403,
    ops_reviewer: 403,
    ops_admin: 200,
    auditor: 403,
    'no role': 403,
  }
  // What each caller gets, spelled out. A change to who may do what has
  // to change this table too.
  const expected: Record<string, Record<Role | 'no role', number>> = {
    getOutboxSummary: reads,
    listOutboxEvents: reads,
    getOutboxEvent: reads,
    // With fresh grants for the scopes, so step-up is not the answer
    requeueOutboxEvent: writes,
    listOutboxSwitches: reads,
    setOutboxSwitch: writes,
  }

  it('covers every outbox and switch route', () => {
    expect(Object.keys(expected).sort()).toEqual(
      contracts
        .filter(
          (contract) =>
            contract.path.startsWith('/api/ops/v1/outbox') ||
            contract.path.startsWith('/api/ops/v1/switches')
        )
        .map((contract) => contract.operationId)
        .sort()
    )
  })

  // One test per route, every role inside it, so it stays fast
  it.each(Object.keys(expected))('%s, as every role', async (operationId) => {
    for (const role of [...ROLES, 'no role' as const]) {
      const caller = await person(role === 'no role' ? [] : [role])
      if (operationId === 'setOutboxSwitch') {
        await verify(caller, 'ops:outbox:switch')
      }
      const event = await deadEvent()

      const response =
        operationId === 'requeueOutboxEvent'
          ? await requeue(caller, event)
          : operationId === 'setOutboxSwitch'
            ? await setSwitch(caller, NOOP_SWITCH, false)
            : await call(operationId, {
                cookie: caller.cookie,
                params: { eventId: event.eventId },
              })

      const status = expected[operationId][role]
      expect(response.status, role).toBe(status)
      if (status === 403) {
        expect((await problemOf(response)).code, role).toBe('FORBIDDEN')
      }
      // Refused, or a read: the event is as it was
      if (operationId !== 'requeueOutboxEvent' || status !== 200) {
        expect((await rowOf(event.eventId)).status, role).toBe('dead')
      }
    }
  })
})

describe('GET /api/ops/v1/outbox/summary', () => {
  it('counts by status and by type, names the oldest pending event, and lists the switches', async () => {
    const reviewer = await person(['ops_reviewer'])
    const before = (await (
      await call('getOutboxSummary', { cookie: reviewer.cookie })
    ).json()) as OutboxSummary

    const oldest = await pendingEvent()
    await pendingEvent()
    await deadEvent()

    const response = await call('getOutboxSummary', { cookie: reviewer.cookie })
    expect(response.status).toBe(200)
    const body = (await response.json()) as OutboxSummary
    expect(body.counts.pending).toBe(before.counts.pending + 2)
    expect(body.counts.dead).toBe(before.counts.dead + 1)
    expect(body.byType.find((row) => row.type === NOOP)).toMatchObject({
      handled: true,
      dead: body.counts.dead,
    })
    // The pending event appended first, whichever test appended it
    const [first] = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.status, 'pending'))
      .orderBy(asc(outboxEvents.id))
      .limit(1)
    expect(body.oldestPending).toMatchObject({
      eventId: first.eventId,
      type: NOOP,
    })
    expect(body.oldestPending?.ageSeconds).toBeGreaterThanOrEqual(0)
    expect(first.id <= oldest.id).toBe(true)

    expect(body.handlerTypes).toContain(NOOP)
    expect(body.switches[0]).toMatchObject({
      key: OUTBOX_PAUSED_SWITCH,
      kind: 'emergency_stop',
      label: 'Emergency stop',
      actions: {
        set: { allowed: false, reason: 'OUTBOX_MANAGE_NOT_PERMITTED' },
      },
    })
    expect(body.switches.map((row) => row.key)).toContain(NOOP_SWITCH)
    expect(body.switches).toHaveLength(body.handlerTypes.length + 1)
  })
})

describe('GET /api/ops/v1/outbox/events', () => {
  it('lists dead events first, then the rest oldest first, and walks the pages once each', async () => {
    const aggregateId = crypto.randomUUID()
    const first = await pendingEvent(aggregateId, 'a')
    const second = await pendingEvent(aggregateId, 'b')
    const dead = await deadEvent(aggregateId)
    const reviewer = await person(['ops_reviewer'])

    const seen: OutboxEventSummary[] = []
    let cursor: string | null = null
    do {
      const response = await call('listOutboxEvents', {
        cookie: reviewer.cookie,
        query: { aggregateId, limit: '1', ...(cursor ? { cursor } : {}) },
      })
      expect(response.status).toBe(200)
      const page = (await response.json()) as {
        events: OutboxEventSummary[]
        nextCursor: string | null
      }
      expect(page.events.length).toBeLessThanOrEqual(1)
      seen.push(...page.events)
      cursor = page.nextCursor
    } while (cursor)

    expect(seen.map((event) => event.eventId)).toEqual([
      dead.eventId,
      first.eventId,
      second.eventId,
    ])
    expect(seen[0]).toMatchObject({
      status: 'dead',
      attempts: 33,
      maxAttempts: 33,
      aggregate: {
        type: 'transfer',
        id: aggregateId,
        opsPath: `/ops/transfers/${aggregateId}`,
      },
    })
  })

  it('narrows by status, type and record, and leaves done events out by default', async () => {
    const aggregateId = crypto.randomUUID()
    const pending = await pendingEvent(aggregateId, 'a', 'order')
    const done = await pendingEvent(aggregateId, 'b', 'order')
    await t.db
      .update(outboxEvents)
      .set({ status: 'done', processedAt: new Date() })
      .where(eq(outboxEvents.eventId, done.eventId))
    const reviewer = await person(['ops_reviewer'])

    const ids = async (query: Record<string, string>) => {
      const response = await call('listOutboxEvents', {
        cookie: reviewer.cookie,
        query: { aggregateId, ...query },
      })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { events: OutboxEventSummary[] }
      return body.events.map((event) => event.eventId)
    }

    expect(await ids({})).toEqual([pending.eventId])
    expect(await ids({ status: 'all' })).toEqual([
      pending.eventId,
      done.eventId,
    ])
    expect(await ids({ status: 'done' })).toEqual([done.eventId])
    expect(await ids({ status: 'dead' })).toEqual([])
    expect(await ids({ type: NOOP, aggregateType: 'order' })).toEqual([
      pending.eventId,
    ])
    expect(await ids({ type: 'order.created' })).toEqual([])
    expect(await ids({ aggregateType: 'transfer' })).toEqual([])
  })

  it('refuses a cursor it did not write, and a type that is not one', async () => {
    const reviewer = await person(['ops_reviewer'])
    for (const query of <Record<string, string>[]>[
      { cursor: 'not-a-cursor' },
      { cursor: Buffer.from('["holds","x","y"]').toString('base64url') },
      { type: 'Not A Type' },
      { status: 'stuck' },
    ]) {
      const response = await call('listOutboxEvents', {
        cookie: reviewer.cookie,
        query,
      })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    }
  })
})

describe('GET /api/ops/v1/outbox/events/{eventId}', () => {
  it('shows the record, the attempts, the error in words, the ids of the payload and the gate', async () => {
    const admin = await person(['ops_admin'])
    const event = await deadEvent()

    const response = await call('getOutboxEvent', {
      cookie: admin.cookie,
      params: { eventId: event.eventId },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as OutboxEvent
    expect(body).toMatchObject({
      eventId: event.eventId,
      type: NOOP,
      status: 'dead',
      attempts: 33,
      maxAttempts: 33,
      handled: true,
      lastError:
        'error: division by zero [22012]; via Error: Failed query: select 1/0',
      // Only the ids: no amount, no attempt number
      payloadIds: [{ key: 'orderId', value: event.aggregateId }],
      version: 33 * 4 + 3 + 1,
      actions: { requeue: { allowed: true } },
    })
    expect(body.retryWindow.shortestMinutes).toBeGreaterThanOrEqual(60)
    expect(body.retryWindow.longestMinutes).toBeLessThanOrEqual(130)
    expect(body.auditTrail?.entries.map((entry) => entry.action)).toEqual([
      'outbox.event.dead',
    ])
    expect(JSON.stringify(body)).not.toContain('987.65')
  })

  it('says a failed provider call in plain words, as a transfer does', async () => {
    const admin = await person(['ops_admin'])
    const event = await deadEvent()
    await t.db
      .update(outboxEvents)
      .set({
        lastError:
          'Error: connect ECONNREFUSED 10.0.0.7:443 [ECONNREFUSED]; via ProviderError: Upstream said: account 9900004321 is closed',
      })
      .where(eq(outboxEvents.eventId, event.eventId))

    const body = (await (
      await call('getOutboxEvent', {
        cookie: admin.cookie,
        params: { eventId: event.eventId },
      })
    ).json()) as OutboxEvent
    expect(body.lastError).toBe(
      'The call to the provider failed (connection refused).'
    )
    expect(JSON.stringify(body)).not.toContain('9900004321')
  })

  it('shows a reviewer the reason instead of the action, and no audit trail', async () => {
    const reviewer = await person(['ops_reviewer'])
    const event = await deadEvent()
    const body = (await (
      await call('getOutboxEvent', {
        cookie: reviewer.cookie,
        params: { eventId: event.eventId },
      })
    ).json()) as OutboxEvent
    expect(body.actions.requeue).toEqual({
      allowed: false,
      reason: 'OUTBOX_MANAGE_NOT_PERMITTED',
      message: 'Your role can look at background work but cannot change it.',
    })
    expect(body.auditTrail).toBeNull()
  })

  it('answers 404 for an event that does not exist, and 422 for an id that is not one', async () => {
    const reviewer = await person(['ops_reviewer'])
    const missing = await call('getOutboxEvent', {
      cookie: reviewer.cookie,
      params: { eventId: crypto.randomUUID() },
    })
    expect(missing.status).toBe(404)
    expect((await problemOf(missing)).code).toBe('NOT_FOUND')
    const malformed = await call('getOutboxEvent', {
      cookie: reviewer.cookie,
      params: { eventId: 'nope' },
    })
    expect(malformed.status).toBe(422)
  })
})

describe('POST /api/ops/v1/outbox/events/{eventId}/requeue', () => {
  it('moves a dead event back with fresh attempts and frees the events behind it, once, with one audit row', async () => {
    const admin = await verifiedAdmin()
    const aggregateId = crypto.randomUUID()
    const dead = await deadEvent(aggregateId)
    const behind = await pendingEvent(aggregateId, 'second')

    // The dead event holds back the one behind it
    await runDrain()
    expect((await rowOf(behind.eventId)).status).toBe('pending')

    const key = crypto.randomUUID()
    const response = await requeue(admin, dead, { key })

    expect(response.status).toBe(200)
    const body = (await response.json()) as OutboxEvent
    expect(body).toMatchObject({
      status: 'pending',
      attempts: 0,
      // One requeue, a fresh set of 33 attempts: 1 * 4 * 34 + 0 + 0 + 1
      version: 137,
      actions: {
        requeue: { allowed: false, reason: 'OUTBOX_EVENT_NOT_DEAD' },
      },
    })
    expect((await rowOf(dead.eventId)).requeues).toBe(1)
    // Background work starts once the requeue has committed
    expect(kick.calls).toBe(1)
    expect(body.auditTrail?.entries.map((entry) => entry.action)).toEqual([
      'outbox.event.dead',
      'outbox.event.requeued',
    ])

    const requeued = await auditOf(dead.eventId, 'outbox.event.requeued')
    expect(requeued).toHaveLength(1)
    expect(requeued[0]).toMatchObject({
      actorType: 'operator',
      actorId: admin.id,
      severity: 'high',
      trigger: 'api',
      requestId: response.headers.get('x-request-id'),
      after: { status: 'pending', note: 'FIX_RELEASED' },
    })

    // The same request again is answered from its record
    const again = await requeue(admin, dead, { key })
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await auditOf(dead.eventId, 'outbox.event.requeued')).toHaveLength(1)

    // And the drain runs both, in order
    const result = await runDrain()
    expect(result.done).toBeGreaterThanOrEqual(2)
    expect((await rowOf(dead.eventId)).status).toBe('done')
    expect((await rowOf(behind.eventId)).status).toBe('done')
  })

  it('refuses an event that is not dead, with a code of its own, and changes nothing', async () => {
    const admin = await verifiedAdmin()
    const event = await pendingEvent()

    const response = await requeue(admin, event)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'OUTBOX_EVENT_NOT_DEAD',
      detail:
        'Only a dead event can be requeued. This one is waiting for its next attempt.',
    })
    expect(await auditOf(event.eventId)).toEqual([])
  })

  it('refuses an old copy with STALE_RECORD after someone else requeued it and it died again', async () => {
    const someone = await verifiedAdmin()
    const admin = await verifiedAdmin()
    // The copy the admin looked at: dead after 33 attempts
    const event = await deadEvent()

    // Someone else requeues it, and every attempt fails again, so a
    // drain leaves it dead after 33 attempts, as it was
    expect((await requeue(someone, event)).status).toBe(200)
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, event.eventId))

    const response = await requeue(admin, event)

    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('STALE_RECORD')
    expect((await rowOf(event.eventId)).status).toBe('dead')
    expect(await auditOf(event.eventId, 'outbox.event.requeued')).toHaveLength(
      1
    )
  })

  it('answers a fresh request on an event that died again, rather than an old success', async () => {
    const admin = await verifiedAdmin()
    const event = await deadEvent()
    const first = await requeue(admin, event)
    expect(first.status).toBe(200)
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, event.eventId))
    const again = await rowOf(event.eventId)
    expect(outboxEventVersion(again, 33)).not.toBe(
      outboxEventVersion(event, 33)
    )

    // Requeued from the copy that shows it dead again: a new version,
    // so a new request, and not the stored answer of the first
    const second = await requeue(admin, again)

    expect(second.status).toBe(200)
    expect(second.headers.get('idempotent-replayed')).toBeNull()
    expect(((await second.json()) as OutboxEvent).version).toBe(2 * 4 * 34 + 1)
    expect((await rowOf(event.eventId)).requeues).toBe(2)
  })

  it('refuses an event whose type no handler takes in this version', async () => {
    const admin = await verifiedAdmin()
    const { eventId } = await append(t.db, {
      aggregateType: 'transfer',
      aggregateId: crypto.randomUUID(),
      type: 'nobody.handles',
      key: 'k',
    })
    const [dead] = await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))
      .returning()

    const read = (await (
      await call('getOutboxEvent', {
        cookie: admin.cookie,
        params: { eventId },
      })
    ).json()) as OutboxEvent
    expect(read).toMatchObject({
      handled: false,
      actions: {
        requeue: { allowed: false, reason: 'OUTBOX_EVENT_NOT_HANDLED' },
      },
    })

    const response = await requeue(admin, dead)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'OUTBOX_EVENT_NOT_HANDLED',
      detail:
        'This version has no handler for its type, so it would wait for ever. Release one first.',
    })
    expect((await rowOf(eventId)).status).toBe('dead')
    expect(kick.calls).toBe(0)
    expect(await auditOf(eventId, 'outbox.event.requeued')).toEqual([])
  })

  it('asks for a fresh code first', async () => {
    const admin = await person(['ops_admin'])
    const event = await deadEvent()
    // One for another event is not one for this
    const { eventId } = await deadEvent()
    await verify(admin, 'ops:outbox:requeue', {
      params: { eventId },
      body: { note: 'FIX_RELEASED', expectedVersion: 1 },
    })

    const response = await requeue(admin, event, { hasCode: false })

    expect(response.status).toBe(403)
    expect(await problemOf(response)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:outbox:requeue',
    })
    expect((await rowOf(event.eventId)).status).toBe('dead')
  })

  it('needs a note from the list', async () => {
    const admin = await verifiedAdmin()
    const event = await deadEvent()
    for (const body of [
      { expectedVersion: outboxEventVersion(event, 33) },
      {
        expectedVersion: outboxEventVersion(event, 33),
        note: 'Fixed it, I think',
      },
      { expectedVersion: 0, note: 'FIX_RELEASED' },
    ]) {
      const response = await requeue(admin, event, { body, hasCode: false })
      expect(response.status).toBe(422)
    }
    expect((await rowOf(event.eventId)).status).toBe('dead')
  })

  it('answers 404 for an event that does not exist', async () => {
    const admin = await verifiedAdmin()
    const request = {
      params: { eventId: crypto.randomUUID() },
      body: { note: 'FIX_RELEASED', expectedVersion: 1 },
    }
    await verify(admin, 'ops:outbox:requeue', request)
    const response = await call('requeueOutboxEvent', {
      cookie: admin.cookie,
      ...request,
    })
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
  })
})

describe('GET /api/ops/v1/switches', () => {
  it('lists the emergency stop first, then one switch per handler, with who set each', async () => {
    const admin = await verifiedAdmin()
    await setSwitch(admin, NOOP_SWITCH, true)

    const response = await call('listOutboxSwitches', { cookie: admin.cookie })
    expect(response.status).toBe(200)
    const { switches } = (await response.json()) as {
      switches: OutboxSwitch[]
    }
    expect(switches[0].key).toBe(OUTBOX_PAUSED_SWITCH)
    expect(switches.find((row) => row.key === NOOP_SWITCH)).toMatchObject({
      kind: 'handler',
      eventType: NOOP,
      on: true,
      changedBy: { id: admin.id, name: admin.name },
      actions: { set: { allowed: true } },
    })

    await setSwitch(admin, NOOP_SWITCH, false)
  })
})

describe('PUT /api/ops/v1/switches/{key}', () => {
  it('stops a drain with the emergency stop, and lets the next run go once it is off', async () => {
    const admin = await verifiedAdmin()
    const event = await pendingEvent()

    const on = await setSwitch(admin, OUTBOX_PAUSED_SWITCH, true)
    expect(on.status).toBe(200)
    const body = (await on.json()) as OutboxSwitch
    expect(body).toMatchObject({
      key: OUTBOX_PAUSED_SWITCH,
      on: true,
      changedBy: { id: admin.id },
    })

    // Turned on, there is nothing to start
    expect(kick.calls).toBe(0)

    const stopped = await runDrain()
    expect(stopped).toMatchObject({ stopped: true, claimed: 0, done: 0 })
    expect((await rowOf(event.eventId)).status).toBe('pending')

    const off = await setSwitch(admin, OUTBOX_PAUSED_SWITCH, false)
    expect(off.status).toBe(200)
    expect(((await off.json()) as OutboxSwitch).version).toBe(body.version + 1)

    // Turned off, background work starts at once
    expect(kick.calls).toBe(1)

    const ran = await runDrain()
    expect(ran.stopped).toBe(false)
    expect((await rowOf(event.eventId)).status).toBe('done')

    const audit = await auditOf(OUTBOX_PAUSED_SWITCH, 'system.switch.changed')
    expect(audit.slice(-2).map((row) => row.after)).toEqual([
      { value: true, note: 'HANDLERS_DOING_HARM' },
      { value: false, note: 'CAUSE_FIXED' },
    ])
    expect(audit.at(-1)).toMatchObject({
      actorType: 'operator',
      actorId: admin.id,
      severity: 'high',
      trigger: 'api',
    })
  })

  it('says who turned it on and when, also after somebody set it on once more', async () => {
    const [first, second] = [await verifiedAdmin(), await verifiedAdmin()]
    const set = async (admin: typeof first) =>
      (await (await setSwitch(admin, NOOP_SWITCH, true)).json()) as OutboxSwitch
    const on = await set(first)
    const again = await set(second)
    // How long it has been on goes by this (src/server/alerts)
    expect(again).toMatchObject({
      changedBy: { id: first.id },
      changedAt: on.changedAt,
      version: on.version + 1,
    })
    const audit = await auditOf(NOOP_SWITCH, 'system.switch.changed')
    expect(audit.at(-1)?.actorId).toBe(second.id)
    await setSwitch(first, NOOP_SWITCH, false)
  })

  it('refuses a key the code does not know, and writes nothing', async () => {
    const admin = await verifiedAdmin()
    for (const key of [
      'maintenance_mode',
      handlerPausedSwitch('nobody.handles'),
    ]) {
      const response = await call('setOutboxSwitch', {
        cookie: admin.cookie,
        params: { key },
        body: { value: true, note: 'PLANNED_WORK', expectedVersion: 0 },
      })
      expect(response.status, key).toBe(404)
      expect((await problemOf(response)).code).toBe('OUTBOX_SWITCH_UNKNOWN')
      expect(await switchRow(key)).toBeUndefined()
      expect(await auditOf(key)).toEqual([])
    }
  })

  it('refuses a note that does not fit turning the switch on or off, and writes nothing', async () => {
    const admin = await verifiedAdmin()
    const key = handlerPausedSwitch('conversion.poll')
    for (const [value, note] of [
      [true, 'CAUSE_FIXED'],
      [true, 'PLANNED_WORK_DONE'],
      [false, 'PLANNED_WORK'],
      [false, 'HANDLERS_DOING_HARM'],
    ] as const) {
      const response = await call('setOutboxSwitch', {
        cookie: admin.cookie,
        params: { key },
        body: { value, note, expectedVersion: 0 },
      })
      expect(response.status, note).toBe(422)
      const problem = await problemOf(response)
      expect(problem.code).toBe('VALIDATION_FAILED')
      expect(problem.errors).toEqual([
        {
          path: 'note',
          message: expect.stringMatching(/^This note does not fit/),
        },
      ])
      expect(await switchRow(key)).toBeUndefined()
      expect(await auditOf(key)).toEqual([])
    }
  })

  it('refuses an old copy with STALE_RECORD, also of a switch nobody had set', async () => {
    const admin = await verifiedAdmin()
    const key = handlerPausedSwitch('order.created')
    const first = await call('setOutboxSwitch', {
      cookie: admin.cookie,
      params: { key },
      body: { value: true, note: 'PLANNED_WORK', expectedVersion: 0 },
    })
    expect(first.status).toBe(200)
    expect(((await first.json()) as OutboxSwitch).version).toBe(1)

    // Someone else's copy from before the first change
    const stale = await call('setOutboxSwitch', {
      cookie: admin.cookie,
      params: { key },
      body: { value: false, note: 'CAUSE_FIXED', expectedVersion: 0 },
    })
    expect(stale.status).toBe(409)
    expect((await problemOf(stale)).code).toBe('STALE_RECORD')
    expect(await switchRow(key)).toMatchObject({ value: true, version: 1 })

    await setSwitch(admin, key, false)
  })

  it('lets one of two first changes of a switch through, and refuses the other as stale', async () => {
    const admin = await verifiedAdmin()
    const key = handlerPausedSwitch('conversion.poll')
    expect(await switchRow(key)).toBeUndefined()

    const responses = await Promise.all(
      (['PLANNED_WORK', 'HANDLERS_DOING_HARM'] as const).map((note) =>
        call('setOutboxSwitch', {
          cookie: admin.cookie,
          params: { key },
          body: { value: true, note, expectedVersion: 0 },
        })
      )
    )

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ])
    const loser = responses.find((response) => response.status === 409)!
    expect((await problemOf(loser)).code).toBe('STALE_RECORD')
    expect(await switchRow(key)).toMatchObject({ value: true, version: 1 })
    expect(await auditOf(key, 'system.switch.changed')).toHaveLength(1)

    await setSwitch(admin, key, false)
  })

  it('runs a repeated request once', async () => {
    const admin = await verifiedAdmin()
    const request = {
      cookie: admin.cookie,
      params: { key: NOOP_SWITCH },
      body: {
        value: true,
        note: 'HANDLERS_DOING_HARM',
        expectedVersion: (await switchRow(NOOP_SWITCH))?.version ?? 0,
      },
      key: crypto.randomUUID(),
    }
    const first = await call('setOutboxSwitch', request)
    const again = await call('setOutboxSwitch', request)
    expect(first.status).toBe(200)
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    const changes = await auditOf(NOOP_SWITCH, 'system.switch.changed')
    expect(
      changes.filter(
        (row) => row.requestId === first.headers.get('x-request-id')
      )
    ).toHaveLength(1)

    await setSwitch(admin, NOOP_SWITCH, false)
  })

  it('asks for a fresh code first, and needs a note from the list', async () => {
    const admin = await person(['ops_admin'])
    const challenged = await setSwitch(admin, NOOP_SWITCH, true)
    expect(challenged.status).toBe(403)
    expect(await problemOf(challenged)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:outbox:switch',
    })

    await verify(admin, 'ops:outbox:switch')
    const noNote = await call('setOutboxSwitch', {
      cookie: admin.cookie,
      params: { key: NOOP_SWITCH },
      body: { value: true, expectedVersion: 0 },
    })
    expect(noNote.status).toBe(422)
  })

  it('takes a key whose colon came encoded', async () => {
    const admin = await verifiedAdmin()
    const response = await call('setOutboxSwitch', {
      cookie: admin.cookie,
      // As a client that escapes the path sends it
      params: { key: encodeURIComponent(NOOP_SWITCH) },
      body: {
        value: true,
        note: 'PLANNED_WORK',
        expectedVersion: (await switchRow(NOOP_SWITCH))?.version ?? 0,
      },
    })
    expect(response.status).toBe(200)
    expect(((await response.json()) as OutboxSwitch).key).toBe(NOOP_SWITCH)
    await setSwitch(admin, NOOP_SWITCH, false)
  })
})
