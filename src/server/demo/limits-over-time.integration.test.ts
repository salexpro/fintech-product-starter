import { eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DEMO_DAILY_WRITE_BUDGET } from '~domain/demo/limits'
import { TOUR_STEPS } from '~domain/demo/tour'
import { levelAt } from '~domain/limits/levels'
import { formatDecimal } from '~domain/money/decimal'
import { usualSettlement } from '~domain/orders/settlement'
import type { TransferKind } from '~domain/transfers/transfer'
import type { components } from '~lib/api/schema.gen'
import {
  customerLevels,
  customers,
  demoMetaTable,
  orderFills,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { runBackgroundWork } from '~server/work/run'
import {
  fundTestAcusd,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createCallers, refusalOf, type Person } from '~test/support/callers'
import { spendAll } from '~test/support/spend-all'

import { POST as deposit } from '../../app/api/v1/deposits/route'
import { GET as getLimits } from '../../app/api/v1/me/limits/route'
import { POST as placeOrder } from '../../app/api/v1/orders/route'
import { POST as withdraw } from '../../app/api/v1/withdrawals/route'
import { journeyCookieName, journeyCookieValue, newJourneyId } from './journeys'
import { worldTimeline } from './world'

// The limits over time in the demo, where every visitor is the same Jordan.
// What one visitor moved must not be in the way of the next, and nobody may
// be stopped by them on the tour.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

type Limits = components['schemas']['Limits']

const MINUTE = 60_000
const start = new Date('2026-04-07T09:00:00.000Z')

let t: TestDb
let clock = start
let jordan: Person & { customerId: string }
let watched: string

const callers = createCallers(
  () => t,
  () => clock
)

beforeAll(async () => {
  t = await createTestDb({ poolMax: 10 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: callers.auth,
    // A visitor's code is a click. What is under test is what comes after
    stepUpEnforcement: 'off',
    now: () => clock,
  })
  jordan = await callers.customer()
  await t.db
    .update(customers)
    // As the world does it
    .set({ verifiedAt: worldTimeline(start).opened })
    .where(eq(customers.id, jordan.customerId))
  await t.db.insert(demoMetaTable).values({ epoch: 1, seededAt: start })
  const [address] = await t.db
    .insert(withdrawalDestinations)
    .values({
      customerId: jordan.customerId,
      kind: 'chain_address',
      address: `0x${'5e'.repeat(20)}`,
      label: 'Watched wallet',
      usableAfter: new Date(start.getTime() - 24 * 60 * MINUTE),
      heldBy: 'self_hosted',
      recipient: 'self',
    })
    .returning()
  watched = address.id
})
beforeEach(() => {
  // A day of its own for each test, with new write budgets
  clock = new Date(clock.getTime() + 24 * 60 * MINUTE)
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

let visitors = 0
/** Jordan in the browser of one more visitor. */
function visitor(): Person {
  visitors += 1
  const headers = new Headers(jordan.headers)
  headers.set(
    'cookie',
    `${journeyCookieName()}=${journeyCookieValue(newJourneyId())}`
  )
  headers.set('x-forwarded-for', `2001:db8:0:${visitors.toString(16)}::1`)
  return { ...jordan, headers }
}

/** A payment between Jordan's bank and the app that is over. */
const byBank = (kind: TransferKind, amount: bigint) => ({
  customerId: jordan.customerId,
  kind,
  amount,
  rail: 'bank' as const,
  asset: 'USD',
  state: 'settled' as const,
  fundingSourceId: 'fs_demo_checking',
})

const send = (who: Person, amount: string) =>
  callers.call(withdraw, who, { body: { amount, destinationId: watched } })

const limitsOf = async (who: Person) =>
  (await (await callers.call(getLimits, who)).json()) as Limits

it('puts Jordan on the level Standard from the first minute of the world', () => {
  for (const now of [start, new Date('2026-12-31T23:59:59.999Z')]) {
    const verifiedAt = worldTimeline(now).opened
    expect(levelAt({ verifiedAt, setLevel: null }, now).level).toBe('standard')
  }
})

describe('what the world of the demo moved', () => {
  it('counts for every visitor, as the list beside it shows it', async () => {
    const before = (await limitsOf(visitor())).withdrawal
    await t.db.insert(transfers).values({
      ...byBank('withdrawal', 150_00n),
      // The last moment before anybody could come
      createdAt: start,
    })
    for (const who of [visitor(), visitor()]) {
      const { withdrawal } = await limitsOf(who)
      expect(Number(withdrawal.month.used)).toBe(
        Number(before.month.used) + 150
      )
    }
  })

  it('is free to leave, also what arrived a moment ago', async () => {
    await t.db.insert(transfers).values({
      ...byBank('deposit', 3_000_00n),
      createdAt: start,
      settledAt: clock,
    })
    const { deposit: used, held } = await limitsOf(visitor())
    expect(used.month.used).toBe('3000.00')
    expect(held).toMatchObject({ amount: '0.00', clearAt: null })
  })
})

describe('a deposit of a visitor', () => {
  /** Pays $700.00 in and has it arrive. */
  async function payIn(who: Person) {
    const body = { amount: '700.00', fundingSourceId: 'fs_demo_checking' }
    expect((await callers.call(deposit, who, { body })).status).toBe(201)
    for (let round = 0; round < 6; round += 1) {
      await runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
      })
      clock = new Date(clock.getTime() + MINUTE)
    }
  }

  it('cannot leave for them, and is in the way of nobody else', async () => {
    const who = visitor()
    await payIn(who)
    expect((await limitsOf(who)).held.amount).toBe('700.00')
    expect((await limitsOf(visitor())).held.amount).toBe('0.00')
  })

  it('holds back their dollars, and never the ACUSD the tour sends', async () => {
    const who = visitor()
    await payIn(who)
    // Another visitor spends all there is. The next sign-in adds some
    await spendAll(t, jordan.customerId, 'USD')
    await spendAll(t, jordan.customerId, 'ACUSD')
    await fundTestCustomer(t, jordan.customerId, 10_00n)
    await fundTestAcusd(t, jordan.customerId, 25_00n)

    const bank = { amount: '10.00', fundingSourceId: 'fs_demo_checking' }
    const refused = await callers.call(withdraw, who, { body: bank })
    expect(await refusalOf(refused)).toMatchObject({
      status: 409,
      code: 'DEPOSIT_NOT_CLEARED',
    })
    expect((await send(who, '25.00')).status).toBe(201)
  })
})

describe('a sale of a visitor', () => {
  it('cannot leave for them, with a sentence, and is in the way of nobody else', async () => {
    await fundTestShares(t, jordan.customerId, 5_000_000n)
    const [seller, other] = [visitor(), visitor()]
    const before = await limitsOf(other)
    const placed = await callers.call(placeOrder, seller, {
      body: { symbol: 'NOVA', side: 'sell', type: 'market', quantity: '5' },
    })
    expect(placed.status).toBe(201)
    // The broker takes its seconds, and is asked after them
    for (let run = 0; run < 8; run += 1) {
      clock = new Date(clock.getTime() + 10_000)
      await runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: 'test',
        now: () => clock,
      })
    }
    const [fill] = await t.db.select().from(orderFills)
    const { unsettled, withdrawal } = await limitsOf(seller)
    expect(unsettled).toEqual({
      amount: formatDecimal(fill.amount, 2),
      settlesAt: usualSettlement(fill.executedAt).toISOString(),
    })
    const theirs = await limitsOf(other)
    expect(theirs.unsettled).toEqual(before.unsettled)
    const cents = (dollars: string) => BigInt(dollars.replace('.', ''))
    expect(
      cents(theirs.withdrawal.room.USD.now) - cents(withdrawal.room.USD.now)
    ).toBe(fill.amount)
    expect(withdrawal.room.ACUSD).toEqual(theirs.withdrawal.room.ACUSD)

    // Of all the dollars there are, that much stays
    const response = await callers.call(withdraw, seller, {
      body: {
        amount: theirs.withdrawal.room.USD.now,
        fundingSourceId: 'fs_demo_checking',
      },
    })
    expect(await refusalOf(response)).toMatchObject({
      status: 409,
      code: 'SALE_NOT_SETTLED',
    })
  })
})

// Last, since it sends hundreds of payments. The next run of background work
// would have to handle them all
describe('the tour', () => {
  /** Takes the one payment of the tour so many times in a day. */
  async function take(who: Person, tours: number) {
    await fundTestAcusd(t, jordan.customerId, BigInt(tours) * 25_00n)
    for (let tour = 1; tour <= tours; tour += 1) {
      // Not more than the demo takes in ten minutes
      if (tour % 30 === 0) clock = new Date(clock.getTime() + 11 * MINUTE)
      const response = await send(who, '25.00')
      expect(response.status, `tour ${tour}`).toBe(201)
    }
    expect((await limitsOf(who)).withdrawal.day.used).toBe(`${tours * 25}.00`)
  }

  it('is never stopped by a limit, however often one visitor takes it in a day', async () => {
    // Every step is a write, and the demo lets one address make so many
    const tours = Math.floor(
      DEMO_DAILY_WRITE_BUDGET.perAddress.limit / TOUR_STEPS.length
    )
    expect(tours).toBeGreaterThan(80)
    await take(visitor(), tours)
  })

  it('has room for dozens on the lowest level, should a visitor put Jordan there', async () => {
    const { customerId } = jordan
    await t.db.insert(customerLevels).values({
      customerId,
      level: 'new',
      note: 'REVIEW_OVERDUE',
      setBy: 'a visitor',
      setAt: clock,
    })
    await take(visitor(), 60)
    await t.db
      .delete(customerLevels)
      .where(eq(customerLevels.customerId, customerId))
  })

  it('is not stopped by what other visitors and the demo itself moved', async () => {
    await fundTestAcusd(t, jordan.customerId, 12_000_00n)
    const first = visitor()
    for (let time = 0; time < 5; time += 1) {
      expect((await send(first, '2000.00')).status).toBe(201)
    }
    expect((await refusalOf(await send(first, '25.00'))).code).toBe(
      'LIMIT_REACHED'
    )
    // Nor by somebody who throws the cookie away
    await t.db.insert(transfers).values({
      ...byBank('withdrawal', 9_999_00n),
      createdAt: clock,
    })

    const next = visitor()
    expect((await limitsOf(next)).withdrawal.day.used).toBe('0.00')
    expect((await send(next, '25.00')).status).toBe(201)
    expect((await limitsOf(next)).withdrawal.day.used).toBe('25.00')
  })
})
