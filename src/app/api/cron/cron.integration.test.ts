import { eq, sql } from 'drizzle-orm'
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

import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { Problem } from '~lib/api/problem'
import { EnvError } from '~lib/env'
import {
  authPasskeyChallenge,
  authSession,
  authUser,
  idempotencyRecords,
  outboxEvents,
  rateLimitBuckets,
  stepUpGrants,
  systemSwitches,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime, type RouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { outboxHandlers } from '~server/outbox/handlers'
import { setSwitch } from '~server/system/switches'
import { sweepers, TICK_BUDGET_MS } from '~server/work'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as dailyGet, POST as dailyPost } from './daily/route'
import { POST as tick } from './tick/route'

// The routes a scheduler calls, the way Next.js calls them, on a real
// database. The pipeline in front of them is tested with routes made
// for the purpose in src/server/http.

const ORIGIN = 'http://localhost:3000'

// Long enough for the environment check, and plainly not a real one
const CRON_SECRET = 'test-only-cron-secret-0001'

let t: TestDb
let clock: Date
let runtime: Partial<RouteRuntime>

/** What the test sweeper does on its next run. */
const sweep = { handled: 0, fail: false, runs: 0 }

/** The worker ids the test handler saw its events claimed under. */
const workers: string[] = []

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // Notes the worker that runs it, in this file's copy of the registry
  outboxHandlers.register('test.whoami', async (tx, event) => {
    const [row] = await tx
      .select({ claimedBy: outboxEvents.claimedBy })
      .from(outboxEvents)
      .where(eq(outboxEvents.id, event.id))
    workers.push(row.claimedBy ?? '')
  })
  // This one stands in for a flow's, in this file's copy of the
  // registry only, so its counts are known. The app's own sweepers run
  // too, and have nothing to do here.
  sweepers.register({
    name: 'test.sweep',
    async run() {
      sweep.runs += 1
      if (sweep.fail) throw new Error('the sweeper broke')
      return { handled: sweep.handled }
    },
  })
})

afterAll(() => t.close())

beforeEach(async () => {
  clock = new Date()
  runtime = {
    databaseConfigured: true,
    db: t.db,
    cronSecret: CRON_SECRET,
    now: () => clock,
  }
  setRouteRuntime(runtime)
  sweep.handled = 0
  sweep.fail = false
  sweep.runs = 0
  await t.db.execute(sql`TRUNCATE outbox_events, rate_limit_buckets`)
  await t.db.update(systemSwitches).set({ value: false })
})

afterEach(() => {
  setRouteRuntime(undefined)
  vi.restoreAllMocks()
})

const noParams: RouteContext = { params: Promise.resolve({}) }

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const call = (
  handler: Handler,
  path: string,
  method: 'GET' | 'POST',
  secret: string | null = CRON_SECRET
) =>
  handler(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: secret === null ? {} : { authorization: `Bearer ${secret}` },
    }),
    noParams
  )

const callTick = (secret?: string | null) =>
  call(tick, '/api/cron/tick', 'POST', secret)

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

/** An event the app has a handler for: the one that does nothing. */
const noop = (n: number) =>
  append(t.db, {
    aggregateType: 'thing',
    aggregateId: `thing_${n}`,
    type: 'example.noop',
    key: String(n),
  })

const statusOf = async (eventId: string) =>
  (
    await t.db
      .select({ status: outboxEvents.status })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, eventId))
  )[0].status

describe('POST /api/cron/tick', () => {
  it('runs the outbox and the sweepers, and answers with the counts', async () => {
    const first = await noop(1)
    const second = await noop(2)
    sweep.handled = 4

    const response = await callTick()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      stopped: false,
      outOfTime: false,
      alerts: { status: 'done', opened: 0, closed: 0, sent: 0 },
      outbox: {
        claimed: 2,
        done: 2,
        retried: 0,
        dead: 0,
        released: 0,
        lost: 0,
        reclaimed: 0,
        stopped: false,
        outOfTime: false,
      },
      sweepers: expect.arrayContaining([
        { name: 'test.sweep', handled: 4, stuck: 0, status: 'done' },
      ]),
      handled: 4,
      stuck: 0,
      failed: 0,
    })
    expect(await statusOf(first.eventId)).toBe('done')
    expect(await statusOf(second.eventId)).toBe('done')
  })

  it('answers 401 without the secret and runs nothing', async () => {
    const event = await noop(1)
    const response = await callTick(null)
    expect(response.status).toBe(401)
    expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
    expect(await statusOf(event.eventId)).toBe('pending')
    expect(sweep.runs).toBe(0)
  })

  it('answers 401 with a wrong secret and runs nothing', async () => {
    const event = await noop(1)
    for (const wrong of ['not-the-secret-at-all', `${CRON_SECRET}x`, '']) {
      const response = await callTick(wrong)
      expect(response.status).toBe(401)
      expect(JSON.stringify(await problemOf(response))).not.toContain(
        CRON_SECRET
      )
    }
    expect(await statusOf(event.eventId)).toBe('pending')
    expect(sweep.runs).toBe(0)
  })

  it('answers 503 on a deployment without a secret, even to the right words', async () => {
    setRouteRuntime({ ...runtime, cronSecret: undefined })
    const event = await noop(1)
    for (const secret of [null, CRON_SECRET, 'undefined']) {
      const response = await callTick(secret)
      expect(response.status).toBe(503)
      expect((await problemOf(response)).code).toBe('CRON_NOT_CONFIGURED')
    }
    expect(await statusOf(event.eventId)).toBe('pending')
    expect(sweep.runs).toBe(0)
  })

  it('answers 503 on a deployment without a database', async () => {
    setRouteRuntime({
      databaseConfigured: false,
      cronSecret: CRON_SECRET,
      get db(): never {
        throw new EnvError('DATABASE_URL is not set')
      },
    })
    const response = await callTick()
    expect(response.status).toBe(503)
    expect((await problemOf(response)).code).toBe('DATABASE_NOT_CONFIGURED')
    expect(sweep.runs).toBe(0)
  })

  it('runs nothing with the emergency stop on, and says so', async () => {
    const event = await noop(1)
    sweep.handled = 4
    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })

    const response = await callTick()

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      stopped: true,
      outbox: { stopped: true, claimed: 0, done: 0 },
      sweepers: expect.arrayContaining([
        { name: 'test.sweep', handled: 0, stuck: 0, status: 'skipped' },
      ]),
      handled: 0,
    })
    expect(await statusOf(event.eventId)).toBe('pending')
    expect(sweep.runs).toBe(0)

    // Off again, and the next tick does the work that waited
    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: false,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    expect(await (await callTick()).json()).toMatchObject({
      stopped: false,
      outbox: { done: 1 },
      handled: 4,
    })
  })

  it('still answers 200 when a sweeper throws, with the failure counted', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const event = await noop(1)
    sweep.fail = true

    const response = await callTick()

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      outbox: { done: 1 },
      sweepers: expect.arrayContaining([
        { name: 'test.sweep', handled: 0, stuck: 0, status: 'failed' },
      ]),
      failed: 1,
    })
    expect(await statusOf(event.eventId)).toBe('done')
    expect(String(error.mock.calls[0][0])).toContain('the sweeper broke')
  })

  it('limits how often it can be called, after the secret was checked', async () => {
    for (let i = 0; i < 20; i += 1)
      expect((await callTick(null)).status).toBe(401)
    for (let i = 0; i < 6; i += 1) expect((await callTick()).status).toBe(200)
    const limited = await callTick()
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('gives every run a worker id of its own, whatever request id the caller sends', async () => {
    workers.length = 0
    const runs = []
    for (const [index, handler, path, method] of [
      [1, tick, '/api/cron/tick', 'POST'],
      [2, tick, '/api/cron/tick', 'POST'],
      [3, dailyPost, '/api/cron/daily', 'POST'],
      [4, dailyPost, '/api/cron/daily', 'POST'],
    ] as const) {
      await append(t.db, {
        aggregateType: 'thing',
        aggregateId: `whoami_${index}`,
        type: 'test.whoami',
        key: '1',
      })
      runs.push(
        await handler(
          new Request(`${ORIGIN}${path}`, {
            method,
            headers: {
              authorization: `Bearer ${CRON_SECRET}`,
              'x-request-id': 'the-same-id',
            },
          }),
          noParams
        )
      )
    }

    expect(runs.map((response) => response.status)).toEqual([
      200, 200, 200, 200,
    ])
    expect(workers).toHaveLength(4)
    expect(new Set(workers).size).toBe(4)
    expect(workers[0]).toMatch(/^tick:/)
    expect(workers[2]).toMatch(/^daily:/)
  })

  it('has a budget that fits a function of sixty seconds', () => {
    expect(TICK_BUDGET_MS).toBe(20_000)
  })
})

describe('/api/cron/daily', () => {
  const DAY = 24 * 60 * 60_000
  const hash = 'a'.repeat(64)

  /** One row of each kind that is past its time, and one that is not. */
  async function seedRows() {
    const ago = (ms: number) => new Date(clock.getTime() - ms)
    const ahead = (ms: number) => new Date(clock.getTime() + ms)

    await t.db.insert(stepUpGrants).values([
      {
        userId: 'user_old',
        sessionId: 'session_old',
        scope: 'security:change',
        method: 'totp',
        verifiedAt: ago(3 * DAY),
        expiresAt: ago(2 * DAY),
        singleUse: false,
      },
      {
        // Expired an hour ago: kept for a day, to answer "what let this through"
        userId: 'user_recent',
        sessionId: 'session_recent',
        scope: 'security:change',
        method: 'totp',
        verifiedAt: ago(2 * 60 * 60_000),
        expiresAt: ago(60 * 60_000),
        singleUse: false,
      },
    ])
    await t.db.insert(rateLimitBuckets).values([
      {
        key: 'getMe:user:old',
        windowStart: ago(2 * DAY),
        count: 3,
        expiresAt: ago(2 * DAY - 60_000),
      },
      {
        key: 'getMe:user:current',
        windowStart: ago(1_000),
        count: 1,
        expiresAt: ahead(59_000),
      },
    ])
    await t.db.insert(idempotencyRecords).values([
      {
        namespace: 'assignRoles',
        principalId: 'user_old',
        key: crypto.randomUUID(),
        requestHash: hash,
        status: 'complete',
        responseStatus: 200,
        responseBody: {},
        expiresAt: ago(DAY),
      },
      {
        namespace: 'assignRoles',
        principalId: 'user_current',
        key: crypto.randomUUID(),
        requestHash: hash,
        status: 'complete',
        responseStatus: 200,
        responseBody: {},
        expiresAt: ahead(DAY),
      },
    ])
    // A challenge lives next to a user and a session
    const [user] = await t.db
      .insert(authUser)
      .values({
        id: crypto.randomUUID(),
        name: 'Purge',
        email: `${crypto.randomUUID()}@example.org`,
      })
      .returning()
    const [session] = await t.db
      .insert(authSession)
      .values({
        id: crypto.randomUUID(),
        token: crypto.randomUUID(),
        userId: user.id,
        expiresAt: ahead(DAY),
      })
      .returning()
    const challenge = {
      challenge: 'AAAA',
      purpose: 'enrol',
      userId: user.id,
      sessionId: session.id,
      createdAt: ago(300_000),
    } as const
    await t.db.insert(authPasskeyChallenge).values([
      { ...challenge, expiresAt: ago(1_000) },
      { ...challenge, expiresAt: ahead(1_000) },
    ])
  }

  const left = async () => ({
    grants: (
      await t.db.select({ userId: stepUpGrants.userId }).from(stepUpGrants)
    ).map((row) => row.userId),
    buckets: (
      await t.db
        .select({ key: rateLimitBuckets.key })
        .from(rateLimitBuckets)
        .where(sql`${rateLimitBuckets.key} like 'getMe:%'`)
    ).map((row) => row.key),
    challenges: (
      await t.db
        .select({ expiresAt: authPasskeyChallenge.expiresAt })
        .from(authPasskeyChallenge)
    ).map((row) => row.expiresAt > clock),
    records: (
      await t.db
        .select({ principalId: idempotencyRecords.principalId })
        .from(idempotencyRecords)
    ).map((row) => row.principalId),
  })

  beforeEach(async () => {
    await t.db.execute(
      sql`TRUNCATE step_up_grants, idempotency_records, auth_passkey_challenge`
    )
  })

  it.each([
    ['GET', dailyGet],
    ['POST', dailyPost],
  ] as const)(
    '%s removes what has expired, keeps the rest, and runs the work',
    async (method, handler) => {
      await seedRows()
      const event = await noop(1)
      sweep.handled = 2

      const response = await call(handler, '/api/cron/daily', method)

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        purged: {
          stepUpGrants: 1,
          rateLimitBuckets: 1,
          idempotencyRecords: 1,
          passkeyChallenges: 1,
          businessApplications: 0,
        },
        work: {
          stopped: false,
          outbox: { done: 1 },
          sweepers: expect.arrayContaining([
            { name: 'test.sweep', handled: 2, stuck: 0, status: 'done' },
          ]),
          handled: 2,
        },
      })
      expect(await left()).toEqual({
        grants: ['user_recent'],
        buckets: ['getMe:user:current'],
        records: ['user_current'],
        challenges: [true],
      })
      expect(await statusOf(event.eventId)).toBe('done')
    }
  )

  it('finds nothing to remove the second time', async () => {
    await seedRows()
    await call(dailyPost, '/api/cron/daily', 'POST')
    const again = await call(dailyPost, '/api/cron/daily', 'POST')
    expect(await again.json()).toMatchObject({
      purged: {
        stepUpGrants: 0,
        rateLimitBuckets: 0,
        idempotencyRecords: 0,
        passkeyChallenges: 0,
        businessApplications: 0,
      },
    })
  })

  it.each([
    ['GET', dailyGet],
    ['POST', dailyPost],
  ] as const)(
    '%s needs the secret, and removes nothing without it',
    async (method, handler) => {
      await seedRows()
      const before = await left()

      for (const secret of [null, 'not-the-secret-at-all']) {
        const response = await call(handler, '/api/cron/daily', method, secret)
        expect(response.status).toBe(401)
      }
      setRouteRuntime({ ...runtime, cronSecret: undefined })
      const off = await call(handler, '/api/cron/daily', method)
      expect(off.status).toBe(503)
      expect((await problemOf(off)).code).toBe('CRON_NOT_CONFIGURED')

      expect(await left()).toEqual(before)
      expect(sweep.runs).toBe(0)
    }
  )

  it('still cleans up with the emergency stop on, and moves no flow along', async () => {
    await seedRows()
    const event = await noop(1)
    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })

    const response = await call(dailyGet, '/api/cron/daily', 'GET')

    expect(await response.json()).toMatchObject({
      purged: {
        stepUpGrants: 1,
        rateLimitBuckets: 1,
        idempotencyRecords: 1,
        passkeyChallenges: 1,
        businessApplications: 0,
      },
      work: { stopped: true, outbox: { done: 0 }, handled: 0 },
    })
    expect(await statusOf(event.eventId)).toBe('pending')
    expect(sweep.runs).toBe(0)
  })
})
