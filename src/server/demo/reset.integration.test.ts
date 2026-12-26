import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  sql,
  type SQL,
} from 'drizzle-orm'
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
import { DEMO_WEBHOOK_URL } from '~domain/demo/limits'
import { nightOf } from '~domain/demo/night'
import { PERSONAS, personaByKey } from '~domain/demo/personas'
import { sendingOf } from '~server/business/applications'
import { businessNameOf } from '~server/customers/legal-name'
import { createBetterAuth } from '~server/auth/better-auth/auth'
import {
  provisionUser,
  storedTotpSecretIs,
} from '~server/auth/better-auth/provision'
import type { UserProvisioner } from '~server/auth/adapter'
import {
  createDb,
  createPool,
  withTx,
  type Db,
  type Executor,
  type Tx,
} from '~server/db/client'
import {
  alertMessages,
  alertWatch,
  apiKeys,
  apiKeyUses,
  auditLog,
  authPasskeyChallenge,
  authSession,
  authUser,
  conversions,
  customers,
  demoJourneys,
  demoMetaTable,
  demoWebhookReceipts,
  idempotencyRecords,
  kybApplications,
  kybParties,
  kycApplications,
  mockProviderRecords,
  orders,
  outboxEvents,
  rateLimitBuckets,
  screeningHolds,
  stepUpGrants,
  transfers,
  userRoles,
  webhookDeliveries,
  webhookEndpoints,
  withdrawalDestinations,
} from '~server/db/schema'
import { PERSONA_ADDRESSES } from '~server/db/seed'
import { setRouteRuntime } from '~server/http/runtime'
import { health } from '~server/ledger/health'
import { opsOverview } from '~server/ops/overview'
import { createTestAuth, TEST_ORIGIN } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { demoMeta, markDemoDatabase, OtherPeopleInDatabaseError } from './meta'
import { StrangersInDatabaseError } from './strangers'
import {
  AuthenticatorKeyMismatchError,
  personaAuthenticatorsReadable,
  type StoredSecretCheck,
} from './authenticator-key'
import {
  boundDemoTransaction,
  DEMO_TRANSACTION_LIMITS,
  DemoModeOffError,
  DemoResetBusyError,
  buildMissingWorld,
  KEPT_TABLES,
  resetDemo,
  schemaTables,
  tablesToEmpty,
  tablesToLock,
  type DemoResetOptions,
  type DemoTransactionLimits,
} from './reset'
import {
  checkWorld,
  EXPECTED_QUEUES,
  queuesOf,
  WORLD_CUSTOMERS,
  worldSnapshot,
  worldTimeline,
  type WorldSnapshot,
} from './world'

// The nightly reset of the demo, on a database of its own that is
// marked as the demo's. Demo mode is switched by the test.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

// A world whose own check fails, for the test of a failure at the end
const sabotage = vi.hoisted(() => ({ on: false }))
vi.mock('./world/check', async (original) => {
  const actual = await original<typeof import('./world/check')>()
  return {
    ...actual,
    checkWorld: async (...args: Parameters<typeof actual.checkWorld>) => {
      if (sabotage.on) {
        throw new Error(
          'The demo world did not come out as planned. The test made it so.'
        )
      }
      return actual.checkWorld(...args)
    },
  }
})

const DAY = 24 * 60 * 60 * 1000
const seededAt = new Date('2026-12-01T04:00:00.000Z')
const now = new Date('2026-12-03T04:00:00.000Z')
const later = (days: number) => new Date(now.getTime() + days * DAY)

let t: TestDb
let provision: UserProvisioner
let secretCheck: StoredSecretCheck
/** The identity provider of a deployment with another AUTH_SECRET. */
let other: { provision: UserProvisioner; secretCheck: StoredSecretCheck }

beforeAll(async () => {
  t = await createTestDb({ poolMax: 12 })
  const { auth } = createTestAuth(t)
  provision = (db, input) => provisionUser(auth, db, input)
  secretCheck = (stored, expected) => storedTotpSecretIs(auth, stored, expected)
  const otherAuth = createBetterAuth({
    db: t.db,
    secret: 'test-only-another-secret-another-secret',
    baseUrl: TEST_ORIGIN,
    signUpEnabled: false,
    rateLimit: false,
    trustLocalOrigin: false,
    log: false,
  })
  other = {
    provision: (db, input) => provisionUser(otherAuth, db, input),
    secretCheck: (stored, expected) =>
      storedTotpSecretIs(otherAuth, stored, expected),
  }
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

const reset = (at: Date = now, options: DemoResetOptions = {}) =>
  resetDemo(t.db, at, { provision, secretCheck, ...options })

/** The text of every statement sent to the database while `work` runs. */
async function statementsOf<T>(work: () => Promise<T>) {
  const sent: string[] = []
  const query = Client.prototype.query
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const [first] = args
    sent.push(
      typeof first === 'string'
        ? first
        : String((first as { text?: unknown } | undefined)?.text ?? '')
    )
    return (query as (...rest: unknown[]) => unknown).apply(this, args)
  } as typeof query)
  try {
    return { result: await work(), sent }
  } catch (error) {
    return { error, sent }
  } finally {
    spy.mockRestore()
  }
}

/** The Postgres error code of an error or of what caused it. */
function pgCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as { code?: unknown }
    if (typeof code === 'string') return code
  }
  return undefined
}

const truncates = (sent: string[]) =>
  sent.filter((text) => /\btruncate\b/i.test(text))

const HOUR = 60 * 60 * 1000

/** Moves the last build of the world `hours` before `now`. */
async function builtHoursAgo(hours: number) {
  await t.db
    .update(demoMetaTable)
    .set({ resetAt: new Date(now.getTime() - hours * HOUR) })
}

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

/** Everything but the dollars of who bought shares: they follow the prices. */
function withoutPrices(snapshot: WorldSnapshot) {
  const copy = structuredClone(snapshot)
  for (const id of [jordan.id, 'world_elena_ruiz', 'world_ines_moreau']) {
    copy.customers[id].balances.USD.available = 'follows the prices'
  }
  return copy
}

/** What Jordan made since the first of the played days, as its states. */
async function lastDaysOfJordan() {
  const mine = <
    Table extends typeof transfers | typeof orders | typeof conversions,
  >(
    table: Table
  ) =>
    and(
      eq(
        table.customerId,
        sql`(select id from ${customers} where ${customers.userId} = ${jordan.id})`
      ),
      gte(table.createdAt, worldTimeline(now).cleanDay)
    )
  return {
    transfers: (await t.db.select().from(transfers).where(mine(transfers)))
      .map(({ kind, state }) => `${kind}:${state}`)
      .sort(),
    orders: (await t.db.select().from(orders).where(mine(orders)))
      .map(({ symbol, state }) => `${symbol}:${state}`)
      .sort(),
    conversions: (
      await t.db.select().from(conversions).where(mine(conversions))
    )
      .map(({ direction, state }) => `${direction}:${state}`)
      .sort(),
  }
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
    // What the docs tell of the last days, next to what was before
    expect(await lastDaysOfJordan()).toEqual({
      transfers: [
        'deposit:returned',
        'deposit:settled',
        'deposit:settled',
        'withdrawal:parked',
        'withdrawal:settled',
      ],
      orders: ['ACME:filled', 'NOVA:submitted', 'ORBT:filled'],
      conversions: ['mint:confirmed'],
    })
    expect(mine.transfers.length).toBeGreaterThan(20)
    expect(mine.orders.length).toBeGreaterThan(10)
    // Two of the six ACME and ten of the thirteen ORBT are from last night
    expect(mine.balances.ACME.available).toBe('6.000000')
    expect(mine.balances.ORBT.available).toBe('13.000000')
    // Eighty tours of 25.00, since every visitor is the same Jordan
    expect(mine.balances.ACUSD.available).toBe('2000.000000')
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
      businessApplications: [],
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

  it('gives Dana Ortiz an approved business with money, and Riley one to decide', async () => {
    const [dana] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, 'persona_dana_ortiz'))
    expect(dana).toMatchObject({ kind: 'business', status: 'active' })
    expect(dana.verifiedAt).not.toBeNull()
    expect(await businessNameOf(t.db, dana)).toBe('Example Bakery Lda')
    const { balances } = (await worldSnapshot(t.db)).customers[dana.userId]
    expect(balances.USD.available).toBe('2400.00')

    const [waiting] = await t.db
      .select()
      .from(kybApplications)
      .where(eq(kybApplications.state, 'in_review'))
    expect(await sendingOf(t.db, waiting.id, 1)).toMatchObject({
      legalName: 'Example Freight GmbH',
      companyOutcome: 'refer',
      companyReason: 'REGISTRY_MISMATCH',
    })
    const people = await t.db
      .select({ name: kybParties.name, outcome: kybParties.outcome })
      .from(kybParties)
      .where(eq(kybParties.applicationId, waiting.id))
    expect(people.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'Ivo Lund', outcome: 'clear' },
      { name: 'Mila Brandt', outcome: 'clear' },
    ])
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
    const [business] = await t.db
      .select({ ref: kybApplications.providerReference })
      .from(kybApplications)
      .where(eq(kybApplications.state, 'in_review'))
    handedOver.push(business.ref)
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

  it('empties sessions, visitors, everything they did and its journeys, and keeps the counters of callers', async () => {
    // A visitor, signed in, with a grant and a stored answer, with an
    // id of the shape the demo gives its visitors
    const visitorId = 'visitor_0000000000004821'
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
    // The journey of a transfer a visitor's browser made
    await t.db.insert(demoJourneys).values({
      recordType: 'transfer',
      recordId: crypto.randomUUID(),
      journey: 'j'.repeat(43),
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
    expect(await t.db.select().from(demoJourneys)).toEqual([])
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

  it("empties every visitor's keys and endpoints, and starts again with the world's one endpoint", async () => {
    await reset()
    // A key and an endpoint a visitor made as Morgan, from their browser
    const [key] = await t.db
      .insert(apiKeys)
      .values({
        name: 'Data pipeline',
        prefix: 'ak_visitor0key1',
        secretHash: 'b'.repeat(64),
        scopes: ['events:read'],
        createdBy: morgan.id,
      })
      .returning()
    await t.db.insert(apiKeyUses).values({ keyId: key.id, lastUsedAt: now })
    const [endpoint] = await t.db
      .insert(webhookEndpoints)
      .values({
        url: DEMO_WEBHOOK_URL,
        eventTypes: ['transfer.settled'],
        secretBox: 'sealed',
        createdBy: morgan.id,
      })
      .returning()
    await t.db.insert(demoJourneys).values([
      { recordType: 'api_key', recordId: key.id, journey: 'k'.repeat(43) },
      {
        recordType: 'webhook_endpoint',
        recordId: endpoint.id,
        journey: 'k'.repeat(43),
      },
    ])

    await reset()

    expect(await t.db.select().from(apiKeys)).toEqual([])
    expect(await t.db.select().from(apiKeyUses)).toEqual([])
    expect(await t.db.select().from(demoJourneys)).toEqual([])
    const endpoints = await t.db.select().from(webhookEndpoints)
    expect(endpoints).toHaveLength(1)
    expect(endpoints[0]).toMatchObject({
      url: DEMO_WEBHOOK_URL,
      status: 'active',
      createdBy: morgan.id,
    })
    expect(endpoints[0].id).not.toBe(endpoint.id)
    // What the sink holds is the new world's, one receipt for each try
    const deliveries = await t.db.select().from(webhookDeliveries)
    expect(deliveries.length).toBeGreaterThanOrEqual(3)
    expect(
      deliveries.every((delivery) => delivery.endpointId === endpoints[0].id)
    ).toBe(true)
    const receipts = await t.db.select().from(demoWebhookReceipts)
    expect(receipts).toHaveLength(
      deliveries.reduce((sum, delivery) => sum + delivery.tries, 0)
    )
    expect(receipts.every((receipt) => receipt.signatureChecked)).toBe(true)
  }, 120_000)

  it('runs two resets at once one after the other: the second finds the world fresh and skips', async () => {
    await builtHoursAgo(30)
    const before = (await demoMeta(t.db))!
    const first = await worldSnapshot(t.db)
    const results = await Promise.all([
      reset(now, { unlessBuiltSince: nightOf(now) }),
      reset(now, { unlessBuiltSince: nightOf(now) }),
    ])
    expect(results.map((result) => result.status).sort()).toEqual([
      'reset',
      'skipped',
    ])
    expect((await demoMeta(t.db))!.epoch).toBe(before.epoch + 1)
    // One world, not two
    expect(await worldSnapshot(t.db)).toEqual(first)
  }, 120_000)

  it('waits for a look of the watch that is under way, and neither ends the other', async () => {
    let resetting: ReturnType<typeof reset> | undefined
    await withTx(t.db, async (tx) => {
      // As a look does: this table first, and the others after it
      await tx.select().from(alertWatch).for('update')
      resetting = reset(now)
      await vi.waitFor(async () => {
        const { rows } = await t.db.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        )
        expect(rows).toHaveLength(1)
      })
      // Emptied before the watch's own table, and after it
      await tx.select().from(alertMessages)
      await tx.select().from(customers)
      await tx.select().from(transfers)
    })
    expect((await resetting)?.status).toBe('reset')
  }, 120_000)

  /** A request that is under way as a reset comes, and holds a table. */
  async function withRequestUnderWay(work: () => Promise<unknown>) {
    let resetting: ReturnType<typeof reset> | undefined
    await withTx(t.db, async (tx) => {
      await tx.select().from(withdrawalDestinations)
      resetting = reset(now)
      await vi.waitFor(async () => {
        const { rows } = await t.db.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        )
        expect(rows).toHaveLength(1)
      })
      await work()
    })
    expect((await resetting)?.status).toBe('reset')
  }

  it('is not in the way of what a request writes last, or on a second connection', async () => {
    await withRequestUnderWay(() =>
      withTx(t.db, async (second) => {
        for (const table of [
          auditLog,
          authPasskeyChallenge,
          demoJourneys,
          mockProviderRecords,
        ]) {
          // Fails when the reset that waits has it already
          await second.execute(
            sql`LOCK TABLE ${table} IN ROW EXCLUSIVE MODE NOWAIT`
          )
        }
      })
    )
  }, 120_000)

  it('lets go for a request that asks for another table on a second connection, and comes again', async () => {
    // The database sees no circle here, and would let both wait
    await withRequestUnderWay(() => t.db.select().from(customers))
  }, 120_000)

  it('gets its turn while visitors go on writing', async () => {
    // A write holds this table to its end, also while it stands in line for a
    // customer. Each here does so for longer than one try waits for a table
    let isOver = false
    const pause = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms))
    const writer = async (_: unknown, index: number) => {
      await pause(index * 250)
      while (!isOver) {
        await withTx(t.db, async (tx) => {
          await tx.execute(
            sql`LOCK TABLE ${idempotencyRecords} IN ROW EXCLUSIVE MODE`
          )
          await pause(900)
        })
      }
    }
    const writers = Array.from({ length: 4 }, writer)
    await pause(500)
    const { status } = await reset(now).finally(() => {
      isOver = true
    })
    await Promise.all(writers)
    expect(status).toBe('reset')
  }, 120_000)

  it('waits for all its tables together no longer than for another reset', async () => {
    const meta = await demoMeta(t.db)
    const pause = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms))
    let letGo = () => {}
    const isOver = new Promise<void>((resolve) => {
      letGo = resolve
    })
    const hold = (lock: SQL) =>
      withTx(t.db, async (tx) => {
        await tx.execute(lock)
        await isOver
      })
    const reader = hold(sql`LOCK TABLE ${customers} IN ACCESS SHARE MODE`)
    await pause(200)
    const failing = reset(now, {
      limits: { ...DEMO_TRANSACTION_LIMITS, lock: 5_000 },
    }).catch((thrown: unknown) => thrown)
    // It has let go and come again a few times. Now somebody has the table that
    // it takes first, and waits for the longest
    await pause(3_500)
    const since = performance.now()
    const writer = hold(
      sql`LOCK TABLE ${idempotencyRecords} IN ROW EXCLUSIVE MODE`
    )
    try {
      expect(pgCode(await failing)).toBe('55P03')
      // Only what was left of the five seconds, not another five
      expect(performance.now() - since).toBeLessThan(5_000)
    } finally {
      letGo()
      await Promise.all([reader, writer])
    }
    expect(await demoMeta(t.db)).toEqual(meta)
  }, 60_000)

  it('gives up on another reset that holds the lock past its bound, and changes nothing', async () => {
    const meta = await demoMeta(t.db)
    const holder = await t.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('demo:reset', 0))"
      )
      await expect(
        reset(now, {
          limits: { ...DEMO_TRANSACTION_LIMITS, lock: 200 },
        })
      ).rejects.toThrow(DemoResetBusyError)
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
    expect(await demoMeta(t.db)).toEqual(meta)
  })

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

  it('leaves the old world whole when the new one fails its own check', async () => {
    const before = await worldSnapshot(t.db)
    const counts = await rowCounts()
    const meta = await demoMeta(t.db)
    sabotage.on = true
    try {
      await expect(reset()).rejects.toThrow(
        'The demo world did not come out as planned.'
      )
    } finally {
      sabotage.on = false
    }
    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await worldSnapshot(t.db)).toEqual(before)
    expect(await rowCounts()).toEqual(counts)
  }, 120_000)

  it("refuses, before it empties anything, when the key cannot read the personas' authenticators", async () => {
    const meta = await demoMeta(t.db)
    const counts = await rowCounts()
    const { error, sent } = await statementsOf(() =>
      reset(now, {
        provision: other.provision,
        secretCheck: other.secretCheck,
      })
    )
    expect(error).toBeInstanceOf(AuthenticatorKeyMismatchError)
    expect((error as Error).message).toBe(
      "The demo people's authenticators in this database were written with another AUTH_SECRET, and this one cannot read them. The scripts are for a database on this machine, with the settings it was set up with. A deployment is reset through its route or the fallback workflow, which use its own secret."
    )
    expect(truncates(sent)).toEqual([])
    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await rowCounts()).toEqual(counts)
  }, 120_000)

  it('writes the authenticators again with its own key when told not to check, as the route is', async () => {
    expect(await personaAuthenticatorsReadable(t.db, secretCheck)).toBe(true)
    await reset(now, {
      provision: other.provision,
      secretCheck: other.secretCheck,
      checkAuthenticators: false,
    })
    expect(await personaAuthenticatorsReadable(t.db, other.secretCheck)).toBe(
      true
    )
    expect(await personaAuthenticatorsReadable(t.db, secretCheck)).toBe(false)
    // And back, for the tests after this one
    await reset(now, { checkAuthenticators: false })
    expect(await personaAuthenticatorsReadable(t.db, secretCheck)).toBe(true)
  }, 120_000)

  it('skips a world built since the time it is asked about, and changes nothing', async () => {
    const meta = (await demoMeta(t.db))!
    const counts = await rowCounts()
    const builtAt = meta.resetAt!
    const after = (ms: number) => new Date(builtAt.getTime() + ms)

    // However long ago that was
    const skipped = await reset(after(23 * HOUR), { unlessBuiltSince: builtAt })
    expect(skipped).toEqual({ status: 'skipped', meta, builtAt })
    expect(await demoMeta(t.db)).toEqual(meta)
    expect(await rowCounts()).toEqual(counts)

    const done = await reset(after(HOUR), { unlessBuiltSince: after(1) })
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
    // Visitors with ids of the shape the demo gives them
    await t.db.execute(sql`
      insert into auth_user (id, name, email)
      select 'visitor_' || lpad(to_hex(g), 16, '0'), 'Visitor ' || g, 'visitor.' || g || '@example.org'
        from generate_series(1, ${n / 20}) g`)
    await t.db.execute(sql`
      insert into auth_session (id, token, user_id, expires_at)
      select 'session_' || g, 'token_' || g, 'visitor_' || lpad(to_hex(g), 16, '0'), now() + interval '1 day'
        from generate_series(1, ${n / 20}) g`)

    // Every statement is a round trip to the database. Behind a pooler
    // each one costs a millisecond or more, so their number is what
    // decides the time on a hosted database
    const { result, sent } = await statementsOf(() => reset())
    const statements = sent.length

    expect(result?.status).toBe('reset')
    if (result?.status !== 'reset') return
    // About two seconds next to the database. The bound leaves room for a
    // machine running other tests at the same time
    expect(result.durationMs).toBeLessThan(20_000)
    // Measured at about 3,100. At 5 ms a round trip the limit is under 18
    // seconds of a 60 second function
    expect(statements).toBeLessThan(3_500)
    // The busy day is gone, and the world is back
    const { outbox } = await worldSnapshot(t.db)
    expect(Object.keys(outbox).sort()).toEqual(['dead', 'done'])
    expect(outbox.dead).toBe(1)
    // The world's own, most of them from the three months before
    expect(outbox.done).toBeLessThan(400)
  }, 120_000)

  it('refuses a marked database that holds someone the demo did not make, and changes nothing', async () => {
    await reset()
    // A person of a real product, as on a former demo database reused
    await t.db
      .insert(userRoles)
      .values({ userId: 'product_user_1', role: 'customer', grantedBy: 'ops' })
    try {
      const meta = await demoMeta(t.db)
      const counts = await rowCounts()
      const { error, sent } = await statementsOf(() =>
        reset(later(1), { unlessBuiltSince: nightOf(later(1)) })
      )
      expect(error).toBeInstanceOf(StrangersInDatabaseError)
      expect((error as StrangersInDatabaseError).tables).toEqual(['user_roles'])
      expect((error as Error).message).toMatch(/delete its demo_meta row/)
      expect(truncates(sent)).toEqual([])
      expect(await demoMeta(t.db)).toEqual(meta)
      expect(await rowCounts()).toEqual(counts)
    } finally {
      await t.db.delete(userRoles).where(eq(userRoles.userId, 'product_user_1'))
    }
    // The world's customers and the visitors are the demo's own, and so
    // is a persona or a customer of the world a later version renamed:
    // the demo's ids are known by their namespace
    await t.db.insert(userRoles).values([
      { userId: 'visitor_0000000000000001', role: 'customer' },
      { userId: 'persona_casey_brook', role: 'customer' },
      { userId: 'world_amara_okafor', role: 'customer' },
    ])
    await expect(reset(later(2))).resolves.toMatchObject({ status: 'reset' })
  }, 120_000)

  it('builds no missing world on a marked database that holds someone else', async () => {
    await t.db
      .insert(userRoles)
      .values({ userId: 'product_user_3', role: 'customer', grantedBy: 'ops' })
    try {
      const counts = await rowCounts()
      const { error, sent } = await statementsOf(() =>
        buildMissingWorld(t.db, now, { provision })
      )
      expect(error).toBeInstanceOf(StrangersInDatabaseError)
      expect((error as StrangersInDatabaseError).tables).toEqual(['user_roles'])
      // Refused before it asked whether the world is there
      expect(sent.some((text) => /\binsert\b/i.test(text))).toBe(false)
      expect(await rowCounts()).toEqual(counts)
    } finally {
      await t.db.delete(userRoles).where(eq(userRoles.userId, 'product_user_3'))
    }
    // With only the demo's people, the world there is left as it is
    await expect(buildMissingWorld(t.db, now, { provision })).resolves.toBe(
      'present'
    )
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

describe('resetDemo on a database that is not marked as the demo yet', () => {
  let empty: TestDb
  let taken: TestDb
  let race: TestDb

  beforeAll(async () => {
    ;[empty, taken, race] = await Promise.all([
      createTestDb(),
      createTestDb(),
      createTestDb(),
    ])
  })
  afterAll(() => Promise.all([empty.close(), taken.close(), race.close()]))

  /** A first build, with the mocks writing to `db`. */
  async function firstBuild(db: TestDb, options: DemoResetOptions = {}) {
    setRouteRuntime({ databaseConfigured: true, db: db.db })
    try {
      return await resetDemo(db.db, now, { provision, secretCheck, ...options })
    } finally {
      setRouteRuntime({ databaseConfigured: true, db: t.db })
    }
  }

  it('builds and marks an empty, migrated database in one call', async () => {
    expect(await demoMeta(empty.db)).toBeNull()
    const result = await firstBuild(empty, { unlessBuiltSince: nightOf(now) })
    expect(result).toMatchObject({
      status: 'built',
      meta: { epoch: 1, seededAt: now, resetAt: null },
      durationMs: expect.any(Number),
    })
    expect(await demoMeta(empty.db)).toEqual({
      epoch: 1,
      seededAt: now,
      resetAt: null,
    })
    await checkWorld(empty.db, { now })
    // The next call is an ordinary reset
    const again = await firstBuild(empty)
    expect(again).toMatchObject({ status: 'reset', meta: { epoch: 2 } })
  }, 120_000)

  it('refuses a database that holds someone who is not a persona, and touches nothing', async () => {
    // A customer of a hosted identity provider: no row in auth_user
    await taken.db.insert(customers).values({ userId: 'hosted_user_1' })
    await taken.db
      .insert(userRoles)
      .values({ userId: 'hosted_user_1', role: 'customer', grantedBy: 'ops' })
    const tables = async () =>
      (
        await taken.db.execute<{ n: number }>(
          sql`select (select count(*) from customers)::int
                   + (select count(*) from user_roles)::int
                   + (select count(*) from assets)::int as n`
        )
      ).rows[0].n
    const before = await tables()

    const { error, sent } = await statementsOf(() => firstBuild(taken))
    expect(error).toBeInstanceOf(OtherPeopleInDatabaseError)
    expect((error as OtherPeopleInDatabaseError).tables).toEqual([
      'customers',
      'user_roles',
    ])
    // Refused before it emptied or wrote anything
    expect(truncates(sent)).toEqual([])
    expect(await tables()).toBe(before)
    expect(await taken.db.select().from(demoMetaTable)).toEqual([])
  })

  it('builds once when two first calls come at once', async () => {
    const results = await Promise.all([
      firstBuild(race, { unlessBuiltSince: nightOf(now) }),
      firstBuild(race, { unlessBuiltSince: nightOf(now) }),
    ])
    expect(results.map((result) => result.status).sort()).toEqual([
      'built',
      'skipped',
    ])
    expect(await demoMeta(race.db)).toMatchObject({ epoch: 1, resetAt: null })
    await checkWorld(race.db, { now })
  }, 120_000)
})

describe('the bounds of a transaction of demo work', () => {
  const settings = async (db: Executor) =>
    (
      await db.execute<Record<string, string>>(sql`
        SELECT current_setting('lock_timeout') AS lock,
               current_setting('statement_timeout') AS statement,
               current_setting('idle_in_transaction_session_timeout') AS idle,
               current_setting('transaction_timeout') AS transaction`)
    ).rows[0]

  /** A pool of its own, so a connection the server ends harms no other test. */
  async function withOwnPool<T>(work: (db: Db) => Promise<T>) {
    const pool = createPool(t.url, { max: 1 })
    try {
      return await work(createDb(pool))
    } finally {
      await pool.end()
    }
  }

  it('are set for the transaction alone, never for the session', async () => {
    await withOwnPool(async (db) => {
      const outside = await settings(db)
      const inside = await withTx(db, async (tx) => {
        await boundDemoTransaction(tx)
        return settings(tx)
      })
      expect(inside).toEqual({
        lock: '15s',
        statement: '45s',
        idle: '30s',
        transaction: '50s',
      })
      // The same connection afterwards, as a pooler would hand it on
      expect(await settings(db)).toEqual(outside)
    })
  })

  /**
   * The error the work itself met, in a transaction that then fails:
   * a rollback on a connection the server ended fails as well, and
   * would hide it.
   */
  async function failureIn(db: Db, work: (tx: Tx) => Promise<void>) {
    let met: unknown
    await withTx(db, async (tx) => {
      try {
        await work(tx)
      } catch (error) {
        met = error
        throw error
      }
    }).catch(() => {})
    return met
  }

  /** Every message along the chain of causes. */
  const messagesOf = (error: unknown) => {
    const messages: string[] = []
    for (
      let current = error;
      current instanceof Error;
      current = current.cause
    ) {
      messages.push(current.message)
    }
    return messages.join(' / ')
  }

  const short = (patch: Partial<DemoTransactionLimits>) => ({
    ...DEMO_TRANSACTION_LIMITS,
    ...patch,
  })

  it('end a statement that runs too long', async () => {
    await withOwnPool(async (db) => {
      const error = await failureIn(db, async (tx) => {
        await boundDemoTransaction(tx, short({ statement: 200 }))
        await tx.execute(sql`SELECT pg_sleep(2)`)
      })
      expect(pgCode(error)).toBe('57014')
    })
  })

  it('end the transaction of a client that falls silent, as a frozen function does', async () => {
    await withOwnPool(async (db) => {
      const error = await failureIn(db, async (tx) => {
        await boundDemoTransaction(tx, short({ idle: 200 }))
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        await tx.execute(sql`SELECT 1`)
      })
      // The server ended the connection, and with it the transaction
      expect(messagesOf(error)).toMatch(/not queryable/)
    })
  })

  it('end a transaction that lasts too long in all', async () => {
    await withOwnPool(async (db) => {
      const error = await failureIn(db, async (tx) => {
        await boundDemoTransaction(tx, short({ transaction: 500 }))
        for (let i = 0; i < 5; i += 1) {
          await tx.execute(sql`SELECT pg_sleep(0.2)`)
        }
      })
      // transaction_timeout, which Postgres 17 has
      expect(pgCode(error)).toBe('25P04')
    })
  })
})

describe('the tables a reset empties', () => {
  it('are locked once each, and one that a single statement writes before the one it looks at', () => {
    const order = tablesToLock()
    expect([...order].sort()).toEqual(tablesToEmpty())
    // An INSERT takes its own table, and then auth_user for the foreign key
    for (const table of ['auth_session', 'auth_two_factor']) {
      expect(order.indexOf(table)).toBeLessThan(order.indexOf('auth_user'))
    }
  })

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
        'demo_journeys',
        'ledger_entries',
        'mock_provider_records',
        'outbox_events',
      ])
    )
  })
})
