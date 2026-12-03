import { and, count, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { Client } from 'pg'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { permissionsFor } from '~domain/authz/permissions'
import { PERSONAS, personaByKey } from '~domain/demo/personas'
import { provisionUser } from '~server/auth/better-auth/provision'
import type { UserProvisioner } from '~server/auth/adapter'
import { withTx } from '~server/db/client'
import {
  authSession,
  authUser,
  conversions,
  customers,
  demoMetaTable,
  idempotencyRecords,
  kycApplications,
  mockProviderRecords,
  orders,
  outboxEvents,
  rateLimitBuckets,
  screeningHolds,
  stepUpGrants,
  transfers,
  userRoles,
  withdrawalDestinations,
} from '~server/db/schema'
import { PERSONA_ADDRESSES } from '~server/db/seed'
import { setRouteRuntime } from '~server/http/runtime'
import { health } from '~server/ledger/health'
import { opsOverview } from '~server/ops/overview'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { demoMeta, markDemoDatabase, NotDemoDatabaseError } from './meta'
import {
  DemoModeOffError,
  KEPT_TABLES,
  resetDemo,
  schemaTables,
  tablesToEmpty,
} from './reset'
import {
  EXPECTED_QUEUES,
  queuesOf,
  WORLD_CUSTOMERS,
  worldSnapshot,
  type WorldSnapshot,
} from './world'

// The nightly reset of the demo, on a database of its own that is
// marked as the demo's. Demo mode is switched by the test.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

const DAY = 24 * 60 * 60 * 1000
const seededAt = new Date('2026-12-01T04:00:00.000Z')
const now = new Date('2026-12-03T04:00:00.000Z')
const later = (days: number) => new Date(now.getTime() + days * DAY)

let t: TestDb
let provision: UserProvisioner

beforeAll(async () => {
  t = await createTestDb({ poolMax: 12 })
  const { auth } = createTestAuth(t)
  provision = (db, input) => provisionUser(auth, db, input)
  // The mock providers keep their records in the test's database
  setRouteRuntime({ databaseConfigured: true, db: t.db })
  await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  demo.on = true
})

const reset = (at: Date = now, options = {}) =>
  resetDemo(t.db, at, { provision, ...options })

/** Rows in each table the reset empties, by table name. */
async function rowCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const table of schemaTables()) {
    const result = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(table)}`
    )
    counts[table] = result.rows[0].n
  }
  return counts
}

const jordan = personaByKey('jordan')!
const sam = personaByKey('sam')!
const morgan = personaByKey('morgan')!

/** Everything but Jordan's dollars, which follow the prices of his fills. */
function withoutPrices(snapshot: WorldSnapshot) {
  const copy = structuredClone(snapshot)
  copy.customers[jordan.id].balances.USD.available = 'follows the prices'
  return copy
}

describe('resetDemo', () => {
  it('builds the demo world: the ledger balances and the outbox holds only its one dead event', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await reset()
    expect(result.status).toBe('reset')
    // Nothing failed on the way: the payouts whose provider is down
    // for every try were parked on their last try, not retried
    expect(logged).not.toHaveBeenCalled()
    logged.mockRestore()

    expect((await health(t.db)).ok).toBe(true)
    const unfinished = await t.db
      .select()
      .from(outboxEvents)
      .where(sql`${outboxEvents.status} <> 'done'`)
    expect(unfinished).toHaveLength(1)
    expect(unfinished[0]).toMatchObject({
      status: 'dead',
      type: 'transfer.created',
      aggregateType: 'transfer',
      attempts: 33,
    })
    // The withdrawal it holds back is Ines Moreau's, still created
    const [held] = await t.db
      .select({ state: transfers.state, userId: customers.userId })
      .from(transfers)
      .innerJoin(customers, eq(customers.id, transfers.customerId))
      .where(eq(transfers.id, unfinished[0].aggregateId))
    expect(held).toEqual({ state: 'created', userId: 'world_ines_moreau' })
  }, 120_000)

  it('gives Jordan Lee what the tour needs, and leaves Sam Patel and the staff as they start', async () => {
    const snapshot = await worldSnapshot(t.db)
    const mine = snapshot.customers[jordan.id]
    expect(mine.transfers).toEqual([
      'deposit:returned',
      'deposit:settled',
      'deposit:settled',
      'withdrawal:parked',
      'withdrawal:settled',
    ])
    expect(mine.orders).toEqual([
      'ACME:filled',
      'NOVA:submitted',
      'ORBT:filled',
    ])
    expect(mine.conversions).toEqual(['mint:confirmed'])
    expect(mine.balances.ACME.available).toBe('2.000000')
    expect(mine.balances.ORBT.available).toBe('10.000000')
    expect(mine.balances.ACUSD.available).toBe('200.000000')
    // The open order and the parked withdrawal hold their dollars
    expect(Number(mine.balances.USD.locked)).toBeGreaterThan(90)
    expect(Number(mine.balances.USD.available)).toBeGreaterThan(800)

    // Verified, with an authenticator and the two addresses
    const [user] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, jordan.id))
    expect(user.twoFactorEnabled).toBe(true)
    const [record] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, jordan.id))
    expect(record.verifiedAt).not.toBeNull()
    const addresses = await t.db
      .select({ address: withdrawalDestinations.address })
      .from(withdrawalDestinations)
      .where(eq(withdrawalDestinations.customerId, record.id))
    expect(addresses.map((row) => row.address).sort()).toEqual(
      PERSONA_ADDRESSES.map((entry) => entry.address).sort()
    )

    // The deposit the bank sent back never showed as a success
    const [returned] = await t.db
      .select({ id: transfers.id })
      .from(transfers)
      .where(
        and(
          eq(transfers.customerId, record.id),
          eq(transfers.state, 'returned')
        )
      )
    const moves = await t.db.execute<{ to_state: string }>(
      sql`select to_state from state_transitions where aggregate_id = ${returned.id} order by id`
    )
    expect(moves.rows.map((row) => row.to_state)).not.toContain('settled')

    // Sam has a customer record and nothing else
    expect(snapshot.customers[sam.id]).toEqual({
      transfers: [],
      orders: [],
      conversions: [],
      applications: [],
      holds: [],
      balances: {},
    })
    const [samRecord] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, sam.id))
    expect(samRecord.verifiedAt).toBeNull()

    // Staff have no customer records
    const staff = PERSONAS.filter(
      (persona) => !persona.roles.includes('customer')
    ).map((persona) => persona.id)
    expect(
      await t.db
        .select()
        .from(customers)
        .where(inArray(customers.userId, staff))
    ).toEqual([])
  })

  it('leaves work in every ops queue, and the home counts it as planned', async () => {
    const overview = await opsOverview(t.db, {
      viewerId: morgan.id,
      permissions: permissionsFor(morgan.roles),
      now,
    })
    expect(queuesOf(overview)).toEqual(EXPECTED_QUEUES)
    for (const waiting of Object.values(EXPECTED_QUEUES)) {
      expect(waiting).toBeGreaterThanOrEqual(1)
    }
    expect(overview.emergencyStop.on).toBe(false)
    // The same work, read from the tables themselves
    const [reviews] = await t.db
      .select({ n: count() })
      .from(kycApplications)
      .where(eq(kycApplications.state, 'in_review'))
    const [holds] = await t.db
      .select({ n: count() })
      .from(screeningHolds)
      .where(eq(screeningHolds.state, 'open'))
    const [parked] = await t.db
      .select({ n: count() })
      .from(transfers)
      .where(eq(transfers.state, 'parked'))
    expect([reviews.n, holds.n, parked.n]).toEqual([
      EXPECTED_QUEUES.identityReviews,
      EXPECTED_QUEUES.holds,
      EXPECTED_QUEUES.parkedTransfers,
    ])
  })

  it('keeps the mock providers in agreement with the app', async () => {
    const references = new Set(
      (
        await t.db
          .select({ reference: mockProviderRecords.reference })
          .from(mockProviderRecords)
      ).map((row) => row.reference)
    )
    const handedOver = [
      ...(
        await t.db
          .select({ ref: transfers.providerReference })
          .from(transfers)
          .where(isNotNull(transfers.providerReference))
      ).map((row) => row.ref),
      ...(
        await t.db
          .select({ ref: orders.providerRef })
          .from(orders)
          .where(isNotNull(orders.providerRef))
      ).map((row) => row.ref),
      ...(
        await t.db
          .select({ ref: conversions.providerRef })
          .from(conversions)
          .where(isNotNull(conversions.providerRef))
      ).map((row) => row.ref),
      ...(
        await t.db
          .select({ ref: kycApplications.providerReference })
          .from(kycApplications)
          .where(isNotNull(kycApplications.providerReference))
      ).map((row) => row.ref),
      ...(
        await t.db
          .select({ ref: screeningHolds.providerReference })
          .from(screeningHolds)
          .where(isNotNull(screeningHolds.providerReference))
      ).map((row) => row.ref),
    ]
    // Deposits, payouts, sends, orders, conversions, the check and the hold
    expect(handedOver.length).toBeGreaterThanOrEqual(15)
    for (const ref of handedOver) expect(references.has(ref!)).toBe(true)
  })

  it('builds the same world twice in a row, and moves the epoch on by one each time', async () => {
    const first = await worldSnapshot(t.db)
    const firstCounts = await rowCounts()
    const before = (await demoMeta(t.db))!

    const again = await reset()
    expect(again).toMatchObject({ status: 'reset' })
    expect(again.meta.epoch).toBe(before.epoch + 1)
    expect(await worldSnapshot(t.db)).toEqual(first)
    expect(await rowCounts()).toEqual(firstCounts)

    // A day later the world is the same, but for what the shares cost
    const nextDay = await reset(later(1))
    expect(nextDay.meta).toMatchObject({
      epoch: before.epoch + 2,
      seededAt,
      resetAt: later(1),
    })
    expect(withoutPrices(await worldSnapshot(t.db))).toEqual(
      withoutPrices(first)
    )

    // The personas keep their ids, and the made-up customers theirs
    const ids = (await t.db.select({ id: authUser.id }).from(authUser)).map(
      (row) => row.id
    )
    expect(ids.sort()).toEqual(
      [
        ...PERSONAS.map((persona) => persona.id),
        ...WORLD_CUSTOMERS.map((customer) => customer.id),
      ].sort()
    )
  }, 120_000)

  it('empties sessions, visitors and everything they did, and keeps the counters of callers', async () => {
    // A visitor, signed in, with a grant and a stored answer
    const visitorId = 'visitor_4821'
    await t.db.insert(authUser).values({
      id: visitorId,
      name: 'Visitor 4821',
      email: 'visitor.4821@example.org',
    })
    await t.db
      .insert(userRoles)
      .values({ userId: visitorId, role: 'customer', grantedBy: 'test' })
    for (const userId of [visitorId, jordan.id]) {
      await t.db.insert(authSession).values({
        id: `session_${userId}`,
        token: `token_${userId}`,
        userId,
        expiresAt: later(1),
      })
    }
    await t.db.insert(stepUpGrants).values({
      userId: jordan.id,
      sessionId: `session_${jordan.id}`,
      scope: 'withdrawal:create',
      method: 'totp',
      verifiedAt: now,
      expiresAt: later(1),
      singleUse: true,
    })
    await t.db.insert(idempotencyRecords).values({
      namespace: 'createDeposit',
      principalId: jordan.id,
      key: crypto.randomUUID(),
      requestHash: 'a'.repeat(64),
      expiresAt: later(1),
    })
    await t.db.insert(rateLimitBuckets).values({
      key: 'createDeposit:ip:203.0.113.7',
      windowStart: now,
      count: 3,
      expiresAt: later(1),
    })

    await reset()

    expect(
      await t.db.select().from(authUser).where(eq(authUser.id, visitorId))
    ).toEqual([])
    expect(await t.db.select().from(authSession)).toEqual([])
    expect(await t.db.select().from(stepUpGrants)).toEqual([])
    expect(await t.db.select().from(idempotencyRecords)).toEqual([])
    expect(
      await t.db.select().from(userRoles).where(eq(userRoles.userId, visitorId))
    ).toEqual([])
    // What callers may still do is not handed back by a reset
    expect(
      await t.db
        .select({ count: rateLimitBuckets.count })
        .from(rateLimitBuckets)
        .where(eq(rateLimitBuckets.key, 'createDeposit:ip:203.0.113.7'))
    ).toEqual([{ count: 3 }])
  }, 120_000)

  it('runs two resets at once one after the other', async () => {
    const before = (await demoMeta(t.db))!
    const first = await worldSnapshot(t.db)
    const results = await Promise.all([reset(), reset()])
    expect(results.map((result) => result.status)).toEqual(['reset', 'reset'])
    expect(results.map((result) => result.meta.epoch).sort()).toEqual([
      before.epoch + 1,
      before.epoch + 2,
    ])
    // One world, not two
    expect(await worldSnapshot(t.db)).toEqual(first)
  }, 120_000)

  it('leaves the old world whole when it fails in the middle', async () => {
    const before = await worldSnapshot(t.db)
    const counts = await rowCounts()
    const meta = await demoMeta(t.db)
    await t.db.insert(authSession).values({
      id: 'session_kept',
      token: 'token_kept',
      userId: jordan.id,
      expiresAt: later(1),
    })

    // The tables are empty by the time the personas are written
    let calls = 0
    const failing: UserProvisioner = async (db, input) => {
      calls += 1
      if (calls === 3) throw new Error('The identity provider broke')
      return provision(db, input)
    }
    await expect(reset(now, { provision: failing })).rejects.toThrow(
      'The identity provider broke'
    )

    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await worldSnapshot(t.db)).toEqual(before)
    expect(await rowCounts()).toEqual({
      ...counts,
      auth_session: counts.auth_session + 1,
    })
    await t.db.delete(authSession)
  }, 120_000)

  it('skips while the world is younger than it is asked to be, and changes nothing', async () => {
    const meta = (await demoMeta(t.db))!
    const counts = await rowCounts()
    const builtAt = meta.resetAt!
    const hours = (n: number) => n * 60 * 60 * 1000

    const skipped = await reset(new Date(builtAt.getTime() + hours(19)), {
      unlessBuiltWithinMs: hours(20),
    })
    expect(skipped).toEqual({ status: 'skipped', meta, builtAt })
    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await rowCounts()).toEqual(counts)

    const done = await reset(new Date(builtAt.getTime() + hours(21)), {
      unlessBuiltWithinMs: hours(20),
    })
    expect(done.status).toBe('reset')
    expect(done.meta.epoch).toBe(meta.epoch + 1)
  }, 120_000)

  it('resets a database that holds a busy day of the demo well within a function time limit', async () => {
    // About ten times what a busy day of visitors leaves behind
    const n = 20_000
    await t.db.execute(sql`
      insert into audit_log (actor_type, action, entity_type, entity_id, severity, trigger)
      select 'user', 'transfers.transfer.created', 'transfer', g::text, 'low', 'api'
        from generate_series(1, ${n}) g`)
    await t.db.execute(sql`
      insert into state_transitions (aggregate_type, aggregate_id, from_state, to_state, actor_type)
      select 'transfer', g::text, 'created', 'submitted', 'system'
        from generate_series(1, ${n}) g`)
    await t.db.execute(sql`
      insert into outbox_events (event_id, aggregate_type, aggregate_id, type, status, processed_at)
      select gen_random_uuid(), 'transfer', g::text, 'transfer.status_due', 'done', now()
        from generate_series(1, ${n}) g`)
    await t.db.execute(sql`
      insert into auth_user (id, name, email)
      select 'visitor_' || g, 'Visitor ' || g, 'visitor.' || g || '@example.org'
        from generate_series(1, ${n / 20}) g`)
    await t.db.execute(sql`
      insert into auth_session (id, token, user_id, expires_at)
      select 'session_' || g, 'token_' || g, 'visitor_' || g, now() + interval '1 day'
        from generate_series(1, ${n / 20}) g`)

    // Every statement is a round trip to the database. Behind a pooler
    // each one costs a millisecond or more, so their number is what
    // decides the time on a hosted database
    let statements = 0
    const query = Client.prototype.query
    const spy = vi
      .spyOn(Client.prototype, 'query')
      .mockImplementation(function (this: Client, ...args: unknown[]) {
        statements += 1
        return (query as (...rest: unknown[]) => unknown).apply(this, args)
      } as typeof query)
    let result
    try {
      result = await reset()
    } finally {
      spy.mockRestore()
    }

    expect(result.status).toBe('reset')
    if (result.status !== 'reset') return
    // Under a second next to the database. The bound leaves room for a
    // machine running other tests at the same time
    expect(result.durationMs).toBeLessThan(20_000)
    // At 5 ms a round trip, under 15 seconds of a 60 second function
    expect(statements).toBeLessThan(3_000)
    // The busy day is gone, and the world is back
    const { outbox } = await worldSnapshot(t.db)
    expect(Object.keys(outbox).sort()).toEqual(['dead', 'done'])
    expect(outbox.dead).toBe(1)
    expect(outbox.done).toBeLessThan(200)
  }, 120_000)

  it('refuses without demo mode, and changes nothing', async () => {
    const meta = await demoMeta(t.db)
    const counts = await rowCounts()
    demo.on = false
    await expect(reset()).rejects.toThrow(DemoModeOffError)
    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await rowCounts()).toEqual(counts)
  })
})

describe('resetDemo on a database that is not the demo', () => {
  let other: TestDb

  beforeAll(async () => {
    other = await createTestDb()
  })
  afterAll(() => other.close())

  it('refuses, and changes nothing', async () => {
    await other.db.insert(authUser).values({
      id: 'user_someone',
      name: 'Someone Else',
      email: 'someone.else@example.org',
    })
    const tables = async () =>
      (
        await other.db.execute<{ n: number }>(
          sql`select (select count(*) from auth_user)::int + (select count(*) from assets)::int as n`
        )
      ).rows[0].n
    const before = await tables()

    await expect(resetDemo(other.db, now, { provision })).rejects.toThrow(
      NotDemoDatabaseError
    )
    expect(await tables()).toBe(before)
    expect(await other.db.select().from(demoMetaTable)).toEqual([])
  })
})

describe('the tables a reset empties', () => {
  it('are every table in the database but the ones it keeps, each named with a reason', async () => {
    const inDatabase = (
      await t.db.execute<{ table_name: string }>(
        sql`select table_name from information_schema.tables
             where table_schema = 'public' and table_type = 'BASE TABLE'
             order by table_name`
      )
    ).rows.map((row) => row.table_name)

    // A table a migration adds outside the schema would show here
    expect(inDatabase).toEqual(schemaTables())
    const kept = Object.keys(KEPT_TABLES).sort()
    for (const table of kept) {
      expect(inDatabase).toContain(table)
      expect(KEPT_TABLES[table].length).toBeGreaterThan(20)
    }
    expect([...tablesToEmpty(), ...kept].sort()).toEqual(inDatabase)
    expect(tablesToEmpty()).toEqual(
      expect.arrayContaining([
        'auth_user',
        'auth_session',
        'audit_log',
        'ledger_entries',
        'mock_provider_records',
        'outbox_events',
      ])
    )
  })
})
