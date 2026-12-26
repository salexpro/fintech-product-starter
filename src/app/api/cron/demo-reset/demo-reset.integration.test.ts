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

import type { Problem } from '~lib/api/problem'
import { provisionUser } from '~server/auth/better-auth/provision'
import { customers, demoMetaTable, rateLimitBuckets } from '~server/db/schema'
import { demoMeta } from '~server/demo/meta'
import { DEMO_TRANSACTION_LIMITS } from '~server/demo/reset'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime, type RouteRuntime } from '~server/http/runtime'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET, POST } from './route'

// The reset route, the way Next.js and the platform's scheduler call
// it, on a database of its own. The reset itself is tested in
// src/server/demo/reset.integration.test.ts.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

// The personas are written with the test's own identity provider
const auth = vi.hoisted(() => ({
  provision: undefined as
    undefined | import('~server/auth/adapter').UserProvisioner,
}))
vi.mock('~server/auth', async (original) => ({
  ...(await original<typeof import('~server/auth')>()),
  getUserProvisioner: () => auth.provision,
}))

// A shorter wait for the lock of demo work, for the test of a busy one
const limits = vi.hoisted(() => ({ lock: 15_000 }))
vi.mock('~server/demo/reset', async (original) => {
  const actual = await original<typeof import('~server/demo/reset')>()
  return {
    ...actual,
    resetDemo: (...[db, now, options]: Parameters<typeof actual.resetDemo>) =>
      actual.resetDemo(db, now, {
        ...options,
        limits: { ...actual.DEMO_TRANSACTION_LIMITS, lock: limits.lock },
      }),
  }
})

const ORIGIN = 'http://localhost:3000'
const CRON_SECRET = 'test-only-cron-secret-0001'
const HOUR = 60 * 60 * 1000

let t: TestDb
let clock: Date
let runtime: Partial<RouteRuntime>

beforeAll(async () => {
  t = await createTestDb()
  const testAuth = createTestAuth(t)
  auth.provision = (db, input) => provisionUser(testAuth.auth, db, input)
})

afterAll(() => t.close())

beforeEach(async () => {
  demo.on = true
  clock = new Date('2026-12-03T04:10:00.000Z')
  runtime = {
    databaseConfigured: true,
    db: t.db,
    cronSecret: CRON_SECRET,
    now: () => clock,
  }
  setRouteRuntime(runtime)
  await t.db.delete(rateLimitBuckets)
})

afterEach(() => setRouteRuntime(undefined))

const noParams: RouteContext = { params: Promise.resolve({}) }

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const call = (
  handler: Handler,
  method: 'GET' | 'POST',
  { secret = CRON_SECRET as string | null, query = '' } = {}
) =>
  handler(
    new Request(`${ORIGIN}/api/cron/demo-reset${query}`, {
      method,
      headers: secret === null ? {} : { authorization: `Bearer ${secret}` },
    }),
    noParams
  )

/**
 * The database as `pnpm demo:seed` leaves it, set up `hoursAgo` before
 * the clock and never reset. Written straight to the table: once the
 * world is in it, the database holds people who are not personas, and
 * markDemoDatabase rightly refuses to mark it again.
 */
async function markedHoursAgo(hoursAgo: number) {
  await t.db.delete(demoMetaTable)
  await t.db.insert(demoMetaTable).values({
    epoch: 1,
    seededAt: new Date(clock.getTime() - hoursAgo * HOUR),
  })
}

const usersNow = async () =>
  (
    await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from auth_user`
    )
  ).rows[0].n

describe('/api/cron/demo-reset outside demo mode', () => {
  it.each([
    ['POST', POST],
    ['GET', GET],
  ] as const)(
    '%s answers 404 to everyone, with the secret or without, and changes nothing',
    async (method, handler) => {
      await markedHoursAgo(30)
      const meta = await demoMeta(t.db)
      demo.on = false
      for (const secret of [CRON_SECRET, null, 'not-the-secret-at-all']) {
        const response = await call(handler, method, {
          secret,
          query: method === 'POST' ? '?force=true' : '',
        })
        expect(response.status).toBe(404)
        expect(((await response.json()) as Problem).code).toBe('NOT_FOUND')
      }
      expect(await demoMeta(t.db)).toEqual(meta)
      // Not even a rate limit count: nothing touched the database
      expect(await t.db.select().from(rateLimitBuckets)).toEqual([])
    }
  )
})

describe('/api/cron/demo-reset in demo mode', () => {
  it('needs the secret, and resets nothing without it', async () => {
    await markedHoursAgo(30)
    const meta = await demoMeta(t.db)
    for (const secret of [null, 'not-the-secret-at-all']) {
      expect((await call(POST, 'POST', { secret })).status).toBe(401)
      expect((await call(GET, 'GET', { secret })).status).toBe(401)
    }
    setRouteRuntime({ ...runtime, cronSecret: undefined })
    const off = await call(POST, 'POST')
    expect(off.status).toBe(503)
    expect(((await off.json()) as Problem).code).toBe('CRON_NOT_CONFIGURED')
    expect(await demoMeta(t.db)).toEqual(meta)
  })

  it('sets up a new database with one call: marks it and builds its first world', async () => {
    const fresh = await createTestDb()
    try {
      setRouteRuntime({ ...runtime, db: fresh.db })
      const response = await call(GET, 'GET')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        status: 'built',
        epoch: 1,
        builtAt: clock.toISOString(),
        durationMs: expect.any(Number),
        detail:
          'The database was set up as the demo, and its world built. This is world 1.',
      })
      expect(await demoMeta(fresh.db)).toEqual({
        epoch: 1,
        seededAt: clock,
        resetAt: null,
      })
      // The fallback a little later finds it fresh
      const again = await call(POST, 'POST')
      expect(await again.json()).toMatchObject({ status: 'skipped', epoch: 1 })
    } finally {
      setRouteRuntime(runtime)
      await fresh.close()
    }
  }, 120_000)

  it('answers 409 on a database that is not marked and holds other people, and empties nothing', async () => {
    await t.db.delete(demoMetaTable)
    // A customer of a hosted identity provider, with no auth_user row
    await t.db
      .insert(customers)
      .values({ userId: 'hosted_user_1' })
      .onConflictDoNothing()
    try {
      const users = await usersNow()
      const response = await call(POST, 'POST', { query: '?force=true' })
      expect(response.status).toBe(409)
      expect((await response.json()) as Problem).toMatchObject({
        code: 'DEMO_DATABASE_NOT_MARKED',
        detail: expect.stringMatching(
          /^This database holds people who are not demo personas/
        ),
      })
      expect(await usersNow()).toBe(users)
      expect(await t.db.select().from(demoMetaTable)).toEqual([])
    } finally {
      // Anyone the demo did not make would stop every later reset
      await t.db.delete(customers).where(eq(customers.userId, 'hosted_user_1'))
    }
  })

  it('answers 409 on a marked database that holds someone the demo did not make, and empties nothing', async () => {
    await markedHoursAgo(30)
    await t.db
      .insert(customers)
      .values({ userId: 'product_user_1' })
      .onConflictDoNothing()
    try {
      const users = await usersNow()
      const response = await call(POST, 'POST', { query: '?force=true' })
      expect(response.status).toBe(409)
      expect((await response.json()) as Problem).toMatchObject({
        code: 'DEMO_DATABASE_NOT_MARKED',
        detail: expect.stringMatching(
          /^This database holds people the demo did not make, in customers/
        ),
      })
      expect(await usersNow()).toBe(users)
    } finally {
      await t.db.delete(customers).where(eq(customers.userId, 'product_user_1'))
    }
  })

  it.each([
    ['POST', POST],
    ['GET', GET],
  ] as const)(
    '%s resets a world built before this night, and says so',
    async (method, handler) => {
      // At 02:10, and the night began at 03:00
      await markedHoursAgo(2)
      const response = await call(handler, method)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const body = await response.json()
      expect(body).toEqual({
        status: 'reset',
        epoch: 2,
        builtAt: clock.toISOString(),
        durationMs: expect.any(Number),
        detail: 'The demo was reset. This is world 2.',
      })
      expect(await demoMeta(t.db)).toMatchObject({ epoch: 2, resetAt: clock })
    },
    120_000
  )

  it.each([
    ['POST', POST],
    ['GET', GET],
  ] as const)(
    '%s skips a world of this night, however late it comes, and says so',
    async (method, handler) => {
      // The platform's run came at 04:31, and this one at noon
      clock = new Date('2026-12-03T12:31:00.000Z')
      await markedHoursAgo(8)
      const meta = await demoMeta(t.db)
      const users = await usersNow()
      const response = await call(handler, method)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        status: 'skipped',
        epoch: 1,
        builtAt: meta!.seededAt.toISOString(),
        durationMs: null,
        detail:
          'Skipped: the world was built since the night began at 03:00 UTC. Send force=true to reset it anyway.',
      })
      expect(await demoMeta(t.db)).toEqual(meta)
      expect(await usersNow()).toBe(users)
    }
  )

  it('resets late when nothing did in the night', async () => {
    clock = new Date('2026-12-03T12:31:00.000Z')
    await markedHoursAgo(32)
    const response = await call(POST, 'POST')
    expect(await response.json()).toMatchObject({ status: 'reset', epoch: 2 })
  }, 120_000)

  it('resets on the next night a world that was reset by hand the day before', async () => {
    // Reset by hand at 14:00, and the platform's run comes at 04:10
    await markedHoursAgo(14)
    const response = await call(GET, 'GET')
    expect(await response.json()).toMatchObject({ status: 'reset', epoch: 2 })
  }, 120_000)

  it('answers 409 while another reset holds the lock past its bound', async () => {
    await markedHoursAgo(30)
    const meta = await demoMeta(t.db)
    // Another reset, holding the lock of demo work
    const holder = await t.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('demo:reset', 0))"
      )
      limits.lock = 200
      const response = await call(POST, 'POST', { query: '?force=true' })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({
        code: 'DEMO_RESET_RUNNING',
        detail: 'Another reset of the demo is running. Try again in a minute.',
      })
    } finally {
      limits.lock = DEMO_TRANSACTION_LIMITS.lock
      await holder.query('ROLLBACK')
      holder.release()
    }
    expect(await demoMeta(t.db)).toEqual(meta)
  })

  it('resets a young world when forced, and a run on the same night after that skips', async () => {
    await markedHoursAgo(1)
    const forced = await call(POST, 'POST', { query: '?force=true' })
    expect(await forced.json()).toMatchObject({ status: 'reset', epoch: 2 })

    clock = new Date(clock.getTime() + HOUR)
    const again = await call(POST, 'POST', { query: '?force=false' })
    expect(await again.json()).toMatchObject({ status: 'skipped', epoch: 2 })
  }, 120_000)

  it('refuses a force that is not true or false', async () => {
    await markedHoursAgo(30)
    const response = await call(POST, 'POST', { query: '?force=yes' })
    expect(response.status).toBe(422)
    expect(await demoMeta(t.db)).toMatchObject({ epoch: 1 })
  })

  it('limits how often it can be called, after the secret was checked', async () => {
    await markedHoursAgo(1)
    for (let i = 0; i < 6; i += 1) {
      expect((await call(POST, 'POST')).status).toBe(200)
    }
    const limited = await call(POST, 'POST')
    expect(limited.status).toBe(429)
  })
})
