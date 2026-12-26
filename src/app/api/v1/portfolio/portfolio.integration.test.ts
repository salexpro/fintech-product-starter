import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { customerAccountCode } from '~domain/ledger/accounts'
import { momentsOf } from '~domain/market/history'
import type { InstrumentSymbol } from '~domain/money/assets'
import { withTx } from '~server/db/client'
import {
  conversions,
  customers,
  ledgerJournals,
  orders,
  outboxEvents,
  transfers,
} from '~server/db/schema'
import { ROUTE_CONTRACT } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { balances } from '~server/ledger'
import {
  brokerProvider,
  type BrokerFill,
  type BrokerOrderStatus,
} from '~server/providers/broker'
import { marketDataProvider } from '~server/providers/marketData'
import { addDestination } from '~server/transfers/destinations'
import { runBackgroundWork } from '~server/work/run'
import { createTestAuth, TEST_ORIGIN } from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  callRoute,
  signedIn,
  type Caller,
  type Route,
} from '~test/support/route-caller'

import { POST as createConversion } from '../conversions/route'
import { POST as createDeposit } from '../deposits/route'
import { POST as cancelOrder } from '../orders/[orderId]/cancel/route'
import { POST as placeOrder } from '../orders/route'
import { POST as createWithdrawal } from '../withdrawals/route'
import { GET as getHistory } from './history/route'
import { GET as getPortfolio } from './route'

// Four weeks in the life of a customer, through the routes and background
// work, and what the chart of their total says afterwards. The prices and
// the fills are written down here, so every total can be worked out on
// paper: the comments do.

/** A moment in May 2026, in UTC. */
const may = (day: number, hour = 10, minute = 0, second = 0) =>
  new Date(Date.UTC(2026, 4, day, hour, minute, second))

const NOW = may(29, 15, 20)
let now = may(4)

/** What one NOVA costs, from each of these moments on. */
const PRICES: readonly (readonly [from: Date, price: bigint])[] = [
  [new Date(0), 400_000n],
  [may(12, 0), 444_444n],
  [may(20, 0), 387_600n],
  [may(28, 0), 412_345n],
]
const priceAt = (at: Date) => PRICES.findLast(([from]) => from <= at)![1]

const market = {
  quoteOf: async (symbol: InstrumentSymbol, at: Date) => ({
    symbol,
    price: priceAt(at),
    asOf: at,
    validUntil: new Date(at.getTime() + 5_000),
  }),
}

/** Orders at the broker, as this test says they stand. */
const atBroker = new Map<
  string,
  { status: BrokerOrderStatus; fills: BrokerFill[] }
>()

interface Person extends Caller {
  customerId: string
}

let t: TestDb
let ana: Person
let bob: Person
/** What Ana is in the middle of when it is all looked at. */
let underWay: Record<'pending' | 'held' | 'due' | 'open', string>

const accountOf = ({ customerId }: Person) => customerAccountCode(customerId)

/** What somebody had at a moment, as the ledger itself said it then. */
interface Look {
  at: Date
  owned: Record<string, bigint>
}
const diary = new Map<Person, Look[]>()

/** Writes down what both have now. What is on its way to them does not count. */
async function lookAtBoth() {
  for (const [person, looks] of diary) {
    const owned: Record<string, bigint> = {}
    for (const row of await balances(t.db, accountOf(person))) {
      if (!['available', 'locked', 'due'].includes(row.bucket)) continue
      owned[row.asset] = (owned[row.asset] ?? 0n) + row.amount
    }
    looks.push({ at: now, owned })
  }
}

/** One run of background work, ten seconds later. */
async function work() {
  now = new Date(now.getTime() + 10_000)
  await runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => now,
  })
  // An event that failed waits by the clock of the database
  await t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(outboxEvents.status, 'pending'))
  await lookAtBoth()
}

const TABLES = { transfer: transfers, order: orders, conversion: conversions }
type Kind = keyof typeof TABLES

/** Somebody asks for something, and the answer has its id. */
async function ask(
  who: Person,
  route: Route,
  body: object,
  params?: Record<string, string>
): Promise<string> {
  const response = await callRoute(route, who, { body, params })
  const answer = (await response.json()) as Record<Kind, { id: string }>
  expect(response.ok, JSON.stringify(answer)).toBe(true)
  await lookAtBoth()
  return (answer.transfer ?? answer.order ?? answer.conversion).id
}

async function stateOf(kind: Kind, id: string): Promise<string> {
  const table = TABLES[kind]
  const [row] = await t.db
    .select({ state: table.state })
    .from(table)
    .where(eq(table.id, id))
  return row.state
}

/** Background work runs until a record is in a state. */
async function until(kind: Kind, id: string, state: string) {
  for (let round = 0; round < 60; round += 1) {
    if ((await stateOf(kind, id)) === state) return
    await work()
  }
  throw new Error(`The ${kind} is ${await stateOf(kind, id)} and not ${state}`)
}

const bank = { fundingSourceId: 'fs_demo_checking' }

async function deposit(who: Person, amount: string, state = 'settled') {
  const id = await ask(who, createDeposit, { amount, ...bank })
  await until('transfer', id, state)
  return id
}

async function withdraw(who: Person, amount: string, state = 'settled') {
  const id = await ask(who, createWithdrawal, { amount, ...bank })
  await until('transfer', id, state)
  return id
}

/** Sends ACUSD to a wallet of their own at another provider. */
async function send(who: Person, amount: string) {
  const destination = await withTx(t.db, (tx) =>
    addDestination(tx, {
      customerId: who.customerId,
      label: 'An address',
      address: `0x${crypto.randomUUID().replaceAll('-', '')}00000011`,
      details: {
        heldBy: 'provider',
        providerId: 'harbor_demo_exchange',
        recipient: 'self',
        recipientName: null,
      },
      actor: { type: 'system' },
      now,
      coolOffHours: 0,
    })
  )
  const id = await ask(who, createWithdrawal, {
    amount,
    destinationId: destination.id,
  })
  await until('transfer', id, 'settled')
}

async function convert(
  who: Person,
  direction: 'mint' | 'burn',
  amount: string,
  state = 'confirmed'
) {
  const id = await ask(who, createConversion, { direction, amount })
  await until('conversion', id, state)
}

async function order(
  who: Person,
  side: 'buy' | 'sell',
  quantity: string,
  limitPrice: string
) {
  const id = await ask(who, placeOrder, {
    symbol: 'NOVA',
    side,
    type: 'limit',
    quantity,
    limitPrice,
  })
  await until('order', id, 'submitted')
  return id
}

/** The broker fills a part of an order: millionths of a share, at a price. */
async function fill(
  id: string,
  quantity: bigint,
  price: bigint,
  state: 'partially_filled' | 'filled' = 'partially_filled'
) {
  const known = atBroker.get(id)!
  known.status = state
  known.fills.push({
    fillId: `fill-${known.fills.length}`,
    quantity,
    price,
    executedAt: now,
    settlesAt: now,
  })
  const before = known.fills.length
  for (let round = 0; round < 60; round += 1) {
    await work()
    const { rows } = await t.pool.query(
      'select count(*)::int as n from order_fills where order_id = $1',
      [id]
    )
    if (rows[0].n === before) return
  }
  throw new Error('The fill was not booked')
}

interface Portfolio {
  asOf: string
  total: string | null
  dayAgo: { at: string; total: string } | null
  positions: {
    asset: { code: string }
    quantity: string
    available: string
    locked: string
    due: string
    pending: string
    price: string | null
    value: string | null
    cost: string | null
    averagePrice: string | null
  }[]
}

interface History {
  range: string
  since: string | null
  points: { at: string; total: string }[]
  moneyIn: string
  moneyOut: string
  gain: string
}

async function read<Body>(who: Person, route: Route, query = '') {
  const response = await route(
    new Request(`${TEST_ORIGIN}${route[ROUTE_CONTRACT].path}${query}`, {
      headers: { cookie: who.cookie },
    }),
    { params: Promise.resolve({}) }
  )
  expect(response.status).toBe(200)
  return (await response.json()) as Body
}

const portfolioOf = (who: Person) => read<Portfolio>(who, getPortfolio)
const historyOf = (who: Person, range: string) =>
  read<History>(who, getHistory, `?range=${range}`)

const cents = (dollars: string) => BigInt(dollars.replace('.', ''))

/** The total of one line of the diary, at the price of a moment. */
function totalOf({ owned }: Look, at: Date): bigint {
  const { USD = 0n, ACUSD = 0n, NOVA = 0n, ...rest } = owned
  expect(rest).toEqual({})
  // Six decimals of ACUSD and of shares, four of a price, two of a cent
  return USD + ACUSD / 10_000n + (NOVA * priceAt(at)) / 100_000_000n
}

beforeAll(async () => {
  t = await createTestDb()
  const auth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: auth.adapter,
    stepUpEnforcement: 'off',
    secondApprovalFrom: null,
    // A deposit can leave at once: this is about what is counted
    depositHoldDays: 0,
    now: () => now,
  })
  marketDataProvider.override({
    ...market,
    quotesOf: (symbols, at) =>
      Promise.all(symbols.map((symbol) => market.quoteOf(symbol, at))),
    historyOf: async (_, over) =>
      momentsOf(over).map((at) => ({ at, price: priceAt(at) })),
  })
  brokerProvider.override({
    placeOrder: async ({ orderId }) => {
      if (!atBroker.has(orderId)) {
        atBroker.set(orderId, { status: 'accepted', fills: [] })
      }
      return { ref: orderId }
    },
    findOrder: async () => null,
    getOrder: async (ref) => ({ ref, reason: null, ...atBroker.get(ref)! }),
    cancelOrder: async ({ ref }) => {
      const known = atBroker.get(ref)!
      known.status = 'cancelled'
      return { ref, reason: null, ...known }
    },
  })
  const customer = async (): Promise<Person> => {
    const who = await signedIn(t, auth)
    const { id } = await createTestCustomer(t, { userId: who.id })
    // Known for a while, so the limits of a new customer are not in the way
    await t.db
      .update(customers)
      .set({ verifiedAt: may(-90) })
      .where(eq(customers.id, id))
    return { ...who, customerId: id }
  }
  ana = await customer()
  bob = await customer()
  diary.set(ana, []).set(bob, [])

  // Bob is there all along, at the same moments and with other amounts
  await deposit(ana, '1000.00')
  await deposit(bob, '7777.77')

  // A deposit that arrives, and that the bank takes back a day later
  now = may(5)
  const late = await deposit(ana, '40.14')
  now = may(6)
  await until('transfer', late, 'returned')
  // One that it sends back before it arrives
  now = may(7)
  await deposit(ana, '40.13', 'returned')

  await withdraw(ana, '100.00')
  // One that the bank refuses, and one that comes back a day later
  now = may(8)
  await withdraw(ana, '40.15', 'failed')
  now = may(9)
  const back = await withdraw(ana, '40.14')
  now = may(10)
  await until('transfer', back, 'returned')

  now = may(11)
  await convert(ana, 'mint', '300.00')
  await convert(bob, 'mint', '500.00')
  // One that fails on the chain
  now = may(12)
  await convert(ana, 'mint', '40.66', 'failed')

  // Four shares asked for, one and a half filled, and the rest cancelled
  now = may(13)
  const buy = await order(ana, 'buy', '4', '45.0000')
  await fill(buy, 1_000_000n, 444_000n)
  const other = await order(bob, 'buy', '2', '45.0000')
  await fill(other, 2_000_000n, 440_001n, 'filled')
  now = may(13, 16, 5)
  await fill(buy, 500_000n, 433_333n)
  now = may(13, 18)
  await ask(ana, cancelOrder, {}, { orderId: buy })
  await until('order', buy, 'cancelled')

  // Parts of a cent leave, twice
  now = may(18)
  await send(ana, '25.015')
  await send(bob, '1.999999')

  now = may(21)
  const sell = await order(ana, 'sell', '0.4', '38.0000')
  await fill(sell, 250_000n, 387_000n)
  await ask(ana, cancelOrder, {}, { orderId: sell })
  await until('order', sell, 'cancelled')

  now = may(22)
  await convert(ana, 'burn', '100.00')
  await convert(ana, 'burn', '40.66', 'failed')
  now = may(25)
  await send(ana, '10.015')

  // And what is under way right now: a deposit that has not arrived, a
  // withdrawal a person has to look at, a mint the chain has not
  // confirmed, and an order nobody has filled
  now = may(29, 15, 19, 0)
  const mint = { direction: 'mint', amount: '50.00' }
  underWay = {
    pending: await ask(ana, createDeposit, { amount: '500.00', ...bank }),
    held: await ask(ana, createWithdrawal, { amount: '60.66', ...bank }),
    due: await ask(ana, createConversion, mint),
    open: await order(ana, 'sell', '1', '60.0000'),
  }
  now = NOW
  await lookAtBoth()
}, 240_000)

afterAll(async () => {
  marketDataProvider.override(undefined)
  brokerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t?.close()
})

describe('what a customer has', () => {
  it('is looked at while something of each kind is under way', async () => {
    const { pending, held, due, open } = underWay
    expect([
      await stateOf('transfer', pending),
      await stateOf('transfer', held),
      await stateOf('conversion', due),
      await stateOf('order', open),
    ]).toEqual(['submitted', 'held', 'submitted', 'submitted'])
  })

  it('is what counting by hand gives', async () => {
    const { asOf, total, dayAgo, positions } = await portfolioOf(ana)
    expect(asOf).toBe(NOW.toISOString())
    const rows = positions.map(({ asset, ...position }) => ({
      asset: asset.code,
      quantity: position.quantity,
      free: position.available,
      locked: position.locked,
      due: position.due,
      pending: position.pending,
      value: position.value,
      cost: position.cost,
      average: position.averagePrice,
    }))
    expect(rows).toEqual([
      {
        // 1,000.00 - 100.00 - 300.00 - 66.07 for shares + 9.67 for some of
        // them + 100.00 from ACUSD - 50.00 on its way to be ACUSD
        asset: 'USD',
        quantity: '593.60',
        free: '532.94',
        locked: '60.66',
        due: '0.00',
        pending: '500.00',
        value: '593.60',
        cost: null,
        average: null,
      },
      {
        // 300 - 25.015 - 100 - 10.015, and 50 being made
        asset: 'ACUSD',
        quantity: '214.970000',
        free: '164.970000',
        locked: '0.000000',
        due: '50.000000',
        pending: '0.000000',
        value: '214.97',
        cost: null,
        average: null,
      },
      {
        // 1.25 at 41.2345 is 51.543125. 1.5 were bought for 66.07, which is
        // 44.04666 each, and 1.25 of them have cost 55.0583
        asset: 'NOVA',
        quantity: '1.250000',
        free: '0.250000',
        locked: '1.000000',
        due: '0.000000',
        pending: '0.000000',
        value: '51.54',
        cost: '55.06',
        average: '44.0467',
      },
    ])
    // The deposit of 500.00 has not arrived and is not in it
    expect(total).toBe('860.11')
    // Nothing came, went or changed its price in the last day
    expect(dayAgo).toEqual({ at: may(28, 15, 20).toISOString(), total })
  })

  it('has nothing of somebody else in it, whose own is right too', async () => {
    const { total, positions } = await portfolioOf(bob)
    expect(positions.map(({ quantity }) => quantity)).toEqual([
      // 7,777.77 - 500.00 - 88.0002 for two shares, the cent above
      '7189.76',
      '498.000001',
      '2.000000',
    ])
    expect(positions[2]).toMatchObject({
      cost: '88.01',
      averagePrice: '44.0050',
    })
    // 7,189.76 + 498.00 + 82.469
    expect(total).toBe('7770.22')
  })
})

describe('what a customer had, over time', () => {
  it('is what counting by hand gives', async () => {
    const history = await historyOf(ana, '1M')
    const at = (day: number, hour: number) =>
      history.points.find((one) => one.at === may(day, hour).toISOString())
        ?.total

    // It begins with the first deposit, on the next whole step
    expect(history.since).toMatch(/^2026-05-04T10:0\d:\d0\.000Z$/)
    expect(history.points[0].at).toBe(may(4, 12).toISOString())
    expect([at(4, 12), at(5, 8)]).toEqual(['1000.00', '1000.00'])
    // 40.14 arrived, and went back. The 40.13 was never here
    expect([at(5, 12), at(6, 8), at(6, 12)]).toEqual([
      '1040.14',
      '1040.14',
      '1000.00',
    ])
    expect([at(7, 8), at(7, 12)]).toEqual(['1000.00', '900.00'])
    // Refused: it had only been set aside
    expect(at(8, 12)).toBe('900.00')
    // 40.14 left, and came back
    expect([at(9, 12), at(10, 8), at(10, 12)]).toEqual([
      '859.86',
      '859.86',
      '900.00',
    ])
    // Dollars became ACUSD, and some that did not
    expect([at(11, 12), at(12, 12)]).toEqual(['900.00', '900.00'])
    // One share for 44.40, worth 44.4444. The rest of the 180.00 for the
    // order is set aside and still theirs
    expect(at(13, 12)).toBe('900.04')
    // Half a share more. Both cost 66.06665, the cent above: 66.07. They
    // are worth 66.6666: 833.93 + 66.66
    expect(at(13, 20)).toBe('900.59')
    // 25.015 ACUSD left: 533.93 + 274.98 + 66.66
    expect([at(18, 8), at(18, 12)]).toEqual(['900.59', '875.57'])
    // The price fell to 38.76: 533.93 + 274.98 + 58.14
    expect([at(19, 20), at(20, 0)]).toEqual(['875.57', '867.05'])
    // A quarter sold at 38.70 is 9.675, the cent below: 9.67.
    // 543.60 + 274.98 + 48.45
    expect(at(21, 12)).toBe('867.03')
    // 100 ACUSD became dollars, and 40.66 did not
    expect(at(22, 12)).toBe('867.03')
    // 10.015 more left: 643.60 + 164.97 + 48.45
    expect([at(25, 8), at(25, 12)]).toEqual(['867.03', '857.02'])
    // The price rose to 41.2345: 643.60 + 164.97 + 51.54
    expect([at(27, 20), at(28, 0)]).toEqual(['857.02', '860.11'])
  })

  it('says what came in, what went out, and what the prices did', async () => {
    const { since, points, ...month } = await historyOf(ana, '1M')
    expect(month).toEqual({
      range: '1M',
      // 1,000.00, 40.14, and the 40.14 that came back
      moneyIn: '1080.28',
      // 40.14 back to the bank, 100.00, 40.14, and 35.03 ACUSD
      moneyOut: '215.31',
      // 66.07 for shares, of which 9.67 came back and 51.54 is there
      gain: '-4.86',
    })
    expect(since).not.toBeNull()
    expect(points.at(-1)).toEqual({ at: NOW.toISOString(), total: '860.11' })

    // The last week begins in the middle of it all, on May 22 at 15:00
    const week = await historyOf(ana, '1W')
    expect(week).toMatchObject({
      since: null,
      moneyIn: '0.00',
      // 174.985 ACUSD became 164.97, which is 174.98 to 164.97 in cents
      moneyOut: '10.01',
      // 1.25 shares went from 48.45 to 51.54
      gain: '3.09',
    })
    expect(week.points[0]).toEqual({
      at: may(22, 15).toISOString(),
      total: '867.03',
    })
  })

  it('is at every point what the balances were then, for both of them', async () => {
    for (const [person, looks] of diary) {
      const { total } = await portfolioOf(person)
      for (const range of ['1D', '1W', '1M', '3M']) {
        const history = await historyOf(person, range)
        expect(history.points.length).toBeGreaterThan(100)
        const wrong = history.points.flatMap((point) => {
          const at = new Date(point.at)
          const look = looks.findLast((one) => one.at <= at)
          const then = look ? totalOf(look, at) : 0n
          return then === cents(point.total)
            ? []
            : [{ ...point, balances: then }]
        })
        expect(wrong, range).toEqual([])
        // And the line ends at the total that stands beside it
        expect(history.points.at(-1)).toEqual({ at: NOW.toISOString(), total })

        const { moneyIn, moneyOut, gain, since, points } = history
        const start = since === null ? cents(points[0].total) : 0n
        expect(
          start + cents(moneyIn) - cents(moneyOut) + cents(gain),
          `the three are the whole change, ${range}`
        ).toBe(cents(total!))
      }
    }
  })

  it('was tried with every kind of journal that changes what a customer has', async () => {
    const kinds = async (reverted: boolean) => {
      const rows = await t.db
        .selectDistinct({ kind: ledgerJournals.kind })
        .from(ledgerJournals)
        .where(
          and(
            sql`${ledgerJournals.kind} like '%.reverted' = ${reverted}`,
            sql`exists (select 1 from ledger_entries e
                  join ledger_accounts a on a.id = e.account_id
                 where e.journal_id = ${ledgerJournals.id}
                   and a.code = ${accountOf(ana)})`
          )
        )
      return rows.map(({ kind }) => kind).toSorted()
    }
    // A new one here needs a day in the life above
    expect(await kinds(false)).toEqual([
      'conversion.burn.confirmed',
      'conversion.burn.locked',
      'conversion.mint.confirmed',
      'conversion.mint.locked',
      'conversion.mint.reserved',
      'conversion.mint.submitted',
      'deposit.initiated',
      'deposit.settled',
      'trade.buy.filled',
      'trade.buy.locked',
      'trade.buy.released',
      'trade.sell.filled',
      'trade.sell.locked',
      'trade.sell.released',
      'withdrawal.locked',
      'withdrawal.settled',
    ])
    expect(await kinds(true)).toEqual([
      'conversion.burn.locked.reverted',
      'conversion.mint.locked.reverted',
      'conversion.mint.reserved.reverted',
      'conversion.mint.submitted.reverted',
      'deposit.initiated.reverted',
      'deposit.settled.reverted',
      'withdrawal.locked.reverted',
      'withdrawal.settled.reverted',
    ])
  })
})
