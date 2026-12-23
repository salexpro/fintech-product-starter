import { and, eq, inArray, like, lt, sql } from 'drizzle-orm'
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

import {
  priceBand,
  priceBucketOf,
  priceBucketStart,
  simulatedPrice,
  simulatedPriceAt,
} from '~domain/market/walk'
import { PRICE_SCALE } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import {
  buyLockFor,
  LIMIT_ORDER_LIFETIME_MS,
  orderNotional,
  worstPriceFor,
} from '~domain/orders/limits'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import type { Customer } from '~server/customers/customers'
import {
  auditLog,
  idempotencyRecords,
  stateTransitions,
  ledgerAccounts,
  ledgerBalances,
  ledgerJournals,
  orderFills,
  orders,
  outboxEvents,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  brokerProvider,
  createMockBroker,
  type BrokerFill,
  type BrokerOrderStatus,
  type BrokerPort,
} from '~server/providers/broker'
import { withTx, type Tx } from '~server/db/client'
import {
  applyBrokerOrder,
  cancelOrderAtBroker,
  endMarketOrder,
  pollOrder,
  submitOrder,
} from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { providerKey } from '~server/providers/key'
import type { OutboxEvent, OutboxHandler } from '~server/outbox/handlers'
import { requeueDead } from '~server/outbox/requeue'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getQuoteRoute } from '../instruments/[symbol]/quote/route'
import { GET as listInstrumentsRoute } from '../instruments/route'
import { POST as cancelRoute } from './[orderId]/cancel/route'
import { GET as getOrderRoute } from './[orderId]/route'
import { GET as listOrdersRoute, POST as placeOrderRoute } from './route'

// A detail read can be caught between two commits. This hook lets a
// test commit a move after the row was read and before its moves are,
// to show the parts of one answer still agree (one snapshot).
const betweenReads = vi.hoisted(() => ({
  run: null as null | (() => Promise<unknown>),
}))
vi.mock('~server/transitions/record', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/transitions/record')>()
  return {
    ...actual,
    timelineOf: async (...args: Parameters<typeof actual.timelineOf>) => {
      const run = betweenReads.run
      betweenReads.run = null
      if (run) await run()
      return actual.timelineOf(...args)
    },
  }
})

// Orders end to end: the routes the way Next.js calls them, the real
// outbox and sweepers, and the mock broker on a clock the test moves.

type ApiOrder = components['schemas']['Order']
type Handler = (request: Request, context: RouteContext) => Promise<Response>

const DELAY_SECONDS = 20

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-03-02T14:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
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
  brokerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  // Each test starts in a quiet minute of its own
  clock = new Date(clock.getTime() + 2 * 24 * 60 * 60 * 1000)
  // With the mock broker, unless the test swaps in a scripted one
  brokerProvider.override(
    createMockBroker({ delaySeconds: () => DELAY_SECONDS })
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  await expectLedgerClean()
})

interface Trader {
  customer: Customer
  cookie: string
}

async function trader(dollars = 0n): Promise<Trader> {
  const user = await createTestUser(testAuth, t)
  const customer = await createTestCustomer(t, { userId: user.id })
  if (dollars > 0n) await fundTestCustomer(t, customer.id, dollars)
  return { customer, cookie: await signIn(testAuth, user) }
}

function request(
  handler: Handler,
  method: 'GET' | 'POST',
  path: string,
  options: {
    cookie: string
    body?: unknown
    key?: string
    params?: Record<string, string>
  }
) {
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: options.cookie })
  if (options.body !== undefined)
    headers.set('content-type', 'application/json')
  if (method === 'POST') {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handler(
    new Request(`${TEST_ORIGIN}${path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

interface OrderBody {
  symbol: string
  side: 'buy' | 'sell'
  type: 'market' | 'limit'
  quantity: string
  limitPrice?: string | null
}

const place = (who: Trader, body: OrderBody, key?: string) =>
  request(placeOrderRoute, 'POST', '/api/v1/orders', {
    cookie: who.cookie,
    body,
    key,
  })

async function placed(who: Trader, body: OrderBody): Promise<ApiOrder> {
  const response = await place(who, body)
  expect(response.status).toBe(201)
  return ((await response.json()) as { order: ApiOrder }).order
}

async function show(who: Trader, orderId: string) {
  const response = await request(
    getOrderRoute,
    'GET',
    `/api/v1/orders/${orderId}`,
    { cookie: who.cookie, params: { orderId } }
  )
  expect(response.status).toBe(200)
  return (await response.json()) as {
    order: ApiOrder
    fills: components['schemas']['OrderFill'][]
    timeline: components['schemas']['TimelineEntry'][]
  }
}

const cancel = (who: Trader, orderId: string, key?: string) =>
  request(cancelRoute, 'POST', `/api/v1/orders/${orderId}/cancel`, {
    cookie: who.cookie,
    params: { orderId },
    key,
  })

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

/** One run of background work, as a kick or the tick would start it. */
const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 10_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

/**
 * Moves the clock and lets background work catch up. A run drains the
 * outbox before the sweepers append their polls, so it takes two runs
 * for a poll to be asked and answered.
 */
async function advance(seconds: number) {
  clock = new Date(clock.getTime() + seconds * 1000)
  for (let run = 0; run < 3; run += 1) await work()
}

async function balancesOf(who: Trader) {
  const rows = await customerBalances(t.db, who.customer.id)
  return Object.fromEntries(
    rows.map((row) => [
      row.asset.code,
      { available: row.available, pending: row.pending, locked: row.locked },
    ])
  )
}

/** After every scenario: balanced, nothing negative, nothing left locked. */
async function expectLedgerClean() {
  const report = await health(t.db)
  expect(report).toMatchObject({ ok: true })

  const negative = await t.db
    .select({ code: ledgerAccounts.code })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(
      and(like(ledgerAccounts.code, 'cust:%'), lt(ledgerBalances.amount, 0n))
    )
  expect(negative).toEqual([])

  const open = await t.db
    .select({ id: orders.id, state: orders.state })
    .from(orders)
    .where(sql`${orders.state} in ('created', 'submitted', 'partially_filled')`)
  expect(open).toEqual([])

  const locked = await t.db
    .select({ code: ledgerAccounts.code, amount: ledgerBalances.amount })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(
      and(
        like(ledgerAccounts.code, 'cust:%'),
        eq(ledgerBalances.bucket, 'locked'),
        sql`${ledgerBalances.amount} <> 0`
      )
    )
  expect(locked).toEqual([])

  const dead = await t.db
    .select({ id: outboxEvents.id })
    .from(outboxEvents)
    .where(eq(outboxEvents.status, 'dead'))
  expect(dead).toEqual([])
}

const priceText = (units: bigint) => formatDecimal(units, PRICE_SCALE)

const SHARE = 1_000_000n

interface Script {
  status: BrokerOrderStatus
  fills: { fillId?: string; quantity: bigint; price: bigint }[]
  reason?: string | null
}

/**
 * A broker that answers every question about any order from a script,
 * for what the mock never does: many fills, odd prices, broken reports.
 * Change `script` to change what it says next. A cancel answers
 * `cancelled` with the fills of the script.
 */
function scriptedBroker(first: Script): BrokerPort & { script: Script } {
  const reportOf = (ref: string, status: BrokerOrderStatus) => ({
    ref,
    status,
    fills: broker.script.fills.map((fill, index): BrokerFill => ({
      fillId: fill.fillId ?? `fill-${index}`,
      quantity: fill.quantity,
      price: fill.price,
      executedAt: new Date(clock.getTime() - 60_000 + index),
    })),
    reason: broker.script.reason ?? null,
  })
  const broker = {
    script: first,
    placeOrder: async ({ orderId }: { orderId: string }) => ({
      ref: `scripted:${orderId}`,
    }),
    getOrder: async (ref: string) => reportOf(ref, broker.script.status),
    cancelOrder: async ({ ref }: { ref: string }) => reportOf(ref, 'cancelled'),
  }
  return broker
}

/** Lets every unfinished outbox event run on the next pass of work. */
const retryNow = () =>
  t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(sql`${outboxEvents.status} <> 'done'`)

/** The outbox events of an order, oldest first. */
const eventsOf = (orderId: string) =>
  t.db
    .select({
      eventId: outboxEvents.eventId,
      type: outboxEvents.type,
      status: outboxEvents.status,
      attempts: outboxEvents.attempts,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, 'order'),
        eq(outboxEvents.aggregateId, orderId)
      )
    )
    .orderBy(outboxEvents.id)

describe('a market buy, then a sell', () => {
  it('locks the quote and the buffer, fills after the delay, and gives back the rest', async () => {
    const who = await trader(1_000_00n)
    const quote = simulatedPriceAt('ACME', clock)
    const worst = worstPriceFor({
      side: 'buy',
      type: 'market',
      quotePrice: quote,
      limitPrice: null,
    })
    const lock = buyLockFor({
      symbol: 'ACME',
      quantity: 2_000_000n,
      price: worst,
    })

    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '2',
    })
    expect(order).toMatchObject({
      state: 'created',
      displayState: 'open',
      group: 'open',
      quantity: '2.000000',
      filledQuantity: '0.000000',
      quotePrice: priceText(quote),
      worstPrice: priceText(worst),
      lockedAmount: formatDecimal(lock, 2),
      filledAmount: '0.00',
    })
    expect((await balancesOf(who)).USD).toEqual({
      available: 1_000_00n - lock,
      pending: 0n,
      locked: lock,
    })

    // Handed to the broker, which takes its time
    const submittedAt = clock
    await work()
    expect((await show(who, order.id)).order.state).toBe('submitted')
    await advance(DELAY_SECONDS - 5)
    expect((await show(who, order.id)).order.displayState).toBe('open')

    await advance(10)
    const done = await show(who, order.id)
    const price = simulatedPriceAt(
      'ACME',
      new Date(submittedAt.getTime() + DELAY_SECONDS * 1000)
    )
    const cost = orderNotional('buy', {
      symbol: 'ACME',
      quantity: 2_000_000n,
      price,
    })
    expect(done.order).toMatchObject({
      state: 'filled',
      displayState: 'filled',
      group: 'done',
      filledQuantity: '2.000000',
      filledAmount: formatDecimal(cost, 2),
    })
    expect(done.fills).toEqual([
      expect.objectContaining({
        quantity: '2.000000',
        price: priceText(price),
        amount: formatDecimal(cost, 2),
      }),
    ])
    // The states a customer is shown, as the order's displayState
    expect(done.timeline.map((entry) => [entry.state, entry.tone])).toEqual([
      ['open', 'done'],
      ['open', 'done'],
      ['filled', 'done'],
    ])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 1_000_00n - cost, pending: 0n, locked: 0n },
      ACME: { available: 2_000_000n, pending: 0n, locked: 0n },
    })

    // Now sell half of it
    const sell = await placed(who, {
      symbol: 'ACME',
      side: 'sell',
      type: 'market',
      quantity: '1',
    })
    expect(sell.lockedAmount).toBe('0.00')
    expect((await balancesOf(who)).ACME).toEqual({
      available: 1_000_000n,
      pending: 0n,
      locked: 1_000_000n,
    })
    const sentAt = clock
    await work()
    await advance(DELAY_SECONDS + 5)
    const sold = await show(who, sell.id)
    const sellPrice = simulatedPriceAt(
      'ACME',
      new Date(sentAt.getTime() + DELAY_SECONDS * 1000)
    )
    const proceeds = orderNotional('sell', {
      symbol: 'ACME',
      quantity: 1_000_000n,
      price: sellPrice,
    })
    expect(sold.order).toMatchObject({
      state: 'filled',
      filledAmount: formatDecimal(proceeds, 2),
    })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 1_000_00n - cost + proceeds, pending: 0n, locked: 0n },
      ACME: { available: 1_000_000n, pending: 0n, locked: 0n },
    })
  })
})

describe('a limit order', () => {
  it('waits for the walk to reach its price, then fills at that price', async () => {
    const who = await trader(1_000_00n)
    const actsAt = new Date(clock.getTime() + DELAY_SECONDS * 1000)
    const first = priceBucketOf(actsAt)
    // The lowest price of the hour after the broker acts, and not at once
    const prices = Array.from({ length: 720 }, (_, index) =>
      simulatedPrice('NOVA', first + index)
    )
    const limit = prices.reduce((min, price) => (price < min ? price : min))
    const hit = prices.indexOf(limit)
    expect(hit).toBeGreaterThan(0)

    const order = await placed(who, {
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: '1.5',
      limitPrice: priceText(limit),
    })
    expect(order.expiresAt).toBe(
      new Date(clock.getTime() + LIMIT_ORDER_LIFETIME_MS).toISOString()
    )
    const lock = buyLockFor({
      symbol: 'NOVA',
      quantity: 1_500_000n,
      price: limit,
    })
    expect(order.lockedAmount).toBe(formatDecimal(lock, 2))

    await work()
    const fillsAt = priceBucketStart(first + hit)
    // Up to the moment before, it is open
    await advance((fillsAt.getTime() - clock.getTime()) / 1000 - 1)
    expect((await show(who, order.id)).order.state).toBe('submitted')

    await advance(61)
    const done = await show(who, order.id)
    const cost = orderNotional('buy', {
      symbol: 'NOVA',
      quantity: 1_500_000n,
      price: limit,
    })
    expect(done.order).toMatchObject({
      state: 'filled',
      filledQuantity: '1.500000',
    })
    expect(done.fills).toEqual([
      expect.objectContaining({
        price: priceText(limit),
        executedAt: fillsAt.toISOString(),
      }),
    ])
    expect((await balancesOf(who)).USD).toEqual({
      available: 1_000_00n - cost,
      pending: 0n,
      locked: 0n,
    })
  })

  it('expires at the end of its day and gives the dollars back', async () => {
    const who = await trader(500_00n)
    const { low } = priceBand('ORBT')
    const order = await placed(who, {
      symbol: 'ORBT',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: priceText(low - 1n),
    })
    await work()
    await advance(60 * 60)
    expect((await show(who, order.id)).order.state).toBe('submitted')
    expect((await balancesOf(who)).USD.locked).toBeGreaterThan(0n)

    await advance(LIMIT_ORDER_LIFETIME_MS / 1000)
    const done = await show(who, order.id)
    expect(done.order).toMatchObject({
      state: 'expired',
      group: 'closed',
      reasonCode: 'TIME_EXPIRED',
    })
    expect(done.timeline.at(-1)).toMatchObject({
      state: 'expired',
      tone: 'failed',
    })
    expect((await balancesOf(who)).USD).toEqual({
      available: 500_00n,
      pending: 0n,
      locked: 0n,
    })
  })
})

describe('the rare cases of the mock broker', () => {
  it('fills part of an order, and a cancel gives the rest back', async () => {
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '2.77',
    })
    const sentAt = clock
    await work()
    await advance(DELAY_SECONDS + 5)
    const partly = await show(who, order.id)
    expect(partly.order).toMatchObject({
      state: 'partially_filled',
      displayState: 'partially_filled',
      group: 'open',
      filledQuantity: '1.385000',
    })

    const asked = await cancel(who, order.id)
    expect(asked.status).toBe(202)
    expect(((await asked.json()) as { order: ApiOrder }).order).toMatchObject({
      state: 'partially_filled',
      displayState: 'cancelling',
      cancelRequested: true,
    })
    // Asking again changes nothing
    expect((await cancel(who, order.id)).status).toBe(202)

    await work()
    const done = await show(who, order.id)
    expect(done.order).toMatchObject({
      state: 'cancelled',
      displayState: 'cancelled',
      group: 'closed',
      reasonCode: 'CANCELLED_BY_CUSTOMER',
      filledQuantity: '1.385000',
    })
    const cost = orderNotional('buy', {
      symbol: 'ORBT',
      quantity: 1_385_000n,
      price: simulatedPriceAt(
        'ORBT',
        new Date(sentAt.getTime() + DELAY_SECONDS * 1000)
      ),
    })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 1_000_00n - cost, pending: 0n, locked: 0n },
      ORBT: { available: 1_385_000n, pending: 0n, locked: 0n },
    })

    // An order that has ended cannot be cancelled
    const late = await cancel(who, order.id)
    expect(late.status).toBe(409)
    expect((await problemOf(late)).code).toBe('ORDER_NOT_OPEN')
  })

  it('rejects an order, and gives everything back', async () => {
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1.13',
    })
    await work()
    await advance(DELAY_SECONDS + 5)
    const done = await show(who, order.id)
    expect(done.order).toMatchObject({
      state: 'rejected',
      reasonCode: 'BROKER_REJECTED',
      reason: 'The broker did not accept this order.',
      filledQuantity: '0.000000',
    })
    expect(done.fills).toEqual([])
    expect(done.timeline.at(-1)).toMatchObject({
      state: 'rejected',
      tone: 'failed',
    })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 1_000_00n, pending: 0n, locked: 0n },
    })
  })

  it('cancels an order before the broker acts on it, with nothing filled', async () => {
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    // Cancelled before it was even sent: the cancel waits its turn
    expect((await cancel(who, order.id)).status).toBe(202)
    await work()
    await advance(DELAY_SECONDS + 5)
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      filledQuantity: '0.000000',
    })
    expect((await balancesOf(who)).USD).toEqual({
      available: 1_000_00n,
      pending: 0n,
      locked: 0n,
    })
  })
})

describe('an order the broker fills in many parts', () => {
  /** Places an order, lets the scripted broker answer, and shows it. */
  async function filledInParts(
    who: Trader,
    body: OrderBody,
    script: Script
  ): Promise<Awaited<ReturnType<typeof show>>> {
    brokerProvider.override(scriptedBroker(script))
    const order = await placed(who, body)
    await work()
    await advance(5)
    return show(who, order.id)
  }

  it('fits a limit buy of 2 at $10.0001 filled as 1 and 1 within its lock of $20.01', async () => {
    const who = await trader(100_00n)
    const price = 10_0001n
    const done = await filledInParts(
      who,
      {
        symbol: 'ACME',
        side: 'buy',
        type: 'limit',
        quantity: '2',
        limitPrice: '10.0001',
      },
      {
        status: 'filled',
        fills: [
          { quantity: SHARE, price },
          { quantity: SHARE, price },
        ],
      }
    )
    expect(done.order).toMatchObject({
      state: 'filled',
      lockedAmount: '20.01',
      filledAmount: '20.01',
    })
    expect(done.fills.map((fill) => fill.amount)).toEqual(['10.01', '10.00'])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 100_00n - 20_01n, pending: 0n, locked: 0n },
      ACME: { available: 2n * SHARE, pending: 0n, locked: 0n },
    })
  })

  it('fits a limit buy of 1 at $10.01 filled as two halves within its lock of $10.01', async () => {
    const who = await trader(100_00n)
    const half = { quantity: SHARE / 2n, price: 10_0100n }
    const done = await filledInParts(
      who,
      {
        symbol: 'NOVA',
        side: 'buy',
        type: 'limit',
        quantity: '1',
        limitPrice: '10.01',
      },
      { status: 'filled', fills: [half, half] }
    )
    expect(done.order).toMatchObject({
      state: 'filled',
      lockedAmount: '10.01',
      filledAmount: '10.01',
    })
    expect(done.fills.map((fill) => fill.amount)).toEqual(['5.01', '5.00'])
    expect((await balancesOf(who)).USD).toEqual({
      available: 100_00n - 10_01n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('records a sell fill worth less than a cent, moving only its shares', async () => {
    const who = await trader(100_00n)
    await filledInParts(
      who,
      {
        symbol: 'ORBT',
        side: 'buy',
        type: 'limit',
        quantity: '1',
        limitPrice: '1.00',
      },
      { status: 'filled', fills: [{ quantity: SHARE, price: 1_0000n }] }
    )
    // Sell a hundredth of a share in two parts, worth less than a cent
    // together: neither part moves a cent, and both move their shares
    const done = await filledInParts(
      who,
      {
        symbol: 'ORBT',
        side: 'sell',
        type: 'limit',
        quantity: '0.01',
        limitPrice: '0.0001',
      },
      {
        status: 'filled',
        fills: [
          { quantity: 100n, price: 1n },
          { quantity: 9_900n, price: 1_0000n },
        ],
      }
    )
    expect(done.order).toMatchObject({
      state: 'filled',
      filledQuantity: '0.010000',
      filledAmount: '0.00',
    })
    expect(done.fills.map((fill) => fill.amount)).toEqual(['0.00', '0.00'])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 100_00n - 1_00n, pending: 0n, locked: 0n },
      ORBT: { available: SHARE - 10_000n, pending: 0n, locked: 0n },
    })
  })

  it('takes one round-up for a buy filled in a hundred tiny parts', async () => {
    const who = await trader(100_00n)
    const price = 10_0001n
    const done = await filledInParts(
      who,
      {
        symbol: 'ACME',
        side: 'buy',
        type: 'limit',
        quantity: '1',
        limitPrice: '10.0001',
      },
      {
        status: 'filled',
        fills: Array.from({ length: 100 }, () => ({
          quantity: SHARE / 100n,
          price,
        })),
      }
    )
    expect(done.fills).toHaveLength(100)
    // A cent a part would have been $11.00 against a lock of $10.01
    expect(done.order).toMatchObject({
      state: 'filled',
      lockedAmount: '10.01',
      filledAmount: '10.01',
    })
    expect((await balancesOf(who)).USD.available).toBe(100_00n - 10_01n)

    // And sold the same way, it pays the whole rounded down once
    const sold = await filledInParts(
      who,
      { symbol: 'ACME', side: 'sell', type: 'market', quantity: '1' },
      {
        status: 'filled',
        fills: Array.from({ length: 100 }, () => ({
          quantity: SHARE / 100n,
          price,
        })),
      }
    )
    expect(sold.order).toMatchObject({ state: 'filled', filledAmount: '10.00' })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 100_00n - 10_01n + 10_00n, pending: 0n, locked: 0n },
      ACME: { available: 0n, pending: 0n, locked: 0n },
    })
  })
})

describe('the audit trail of an order', () => {
  it('has a row for every move a customer can see or that moves money', async () => {
    const who = await trader(1_000_00n)
    const fill = { fillId: 'first', quantity: SHARE, price: 10_0000n }
    const broker = scriptedBroker({ status: 'accepted', fills: [] })
    brokerProvider.override(broker)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '3',
      limitPrice: '10.00',
    })
    await work()
    broker.script = { status: 'partially_filled', fills: [fill] }
    await advance(5)
    broker.script = {
      status: 'partially_filled',
      fills: [fill, { fillId: 'second', quantity: SHARE, price: 9_0000n }],
    }
    await advance(5)
    expect((await cancel(who, order.id)).status).toBe(202)
    await work()

    const rows = await t.db
      .select({ action: auditLog.action, after: auditLog.after })
      .from(auditLog)
      .where(
        and(eq(auditLog.entityType, 'order'), eq(auditLog.entityId, order.id))
      )
      .orderBy(auditLog.id)
    expect(rows.map((row) => row.action)).toEqual([
      'orders.order.placed',
      'orders.order.submitted',
      'orders.order.partially_filled',
      'orders.order.partially_filled',
      'orders.order.cancel_requested',
      'orders.order.cancelled',
    ])
    expect(rows[1].after).toMatchObject({
      state: 'submitted',
      providerRef: `scripted:${order.id}`,
    })
    expect(rows[2].after).toMatchObject({
      state: 'partially_filled',
      filledQuantity: '1000000',
      filledAmount: '1000',
    })
    expect(rows[3].after).toMatchObject({
      filledQuantity: '2000000',
      filledAmount: '1900',
    })
  })
})

describe('a reason from the broker that is not one of ours', () => {
  /** The last move of an order: its reason and detail. */
  const lastMoveOf = async (orderId: string) => {
    const moves = await t.db
      .select({
        toState: stateTransitions.toState,
        reason: stateTransitions.reason,
        detail: stateTransitions.detail,
      })
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateType, 'order'),
          eq(stateTransitions.aggregateId, orderId)
        )
      )
      .orderBy(stateTransitions.id)
    return moves.at(-1)
  }

  const limitBuy: OrderBody = {
    symbol: 'ACME',
    side: 'buy',
    type: 'limit',
    quantity: '1',
    limitPrice: '10.00',
  }

  it('books a rejection under our code, with the broker text in the detail', async () => {
    const who = await trader(100_00n)
    brokerProvider.override(
      scriptedBroker({
        status: 'rejected',
        fills: [],
        reason: 'R-17 price limit',
      })
    )
    const order = await placed(who, limitBuy)
    await work()
    await advance(5)
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'rejected',
      reasonCode: 'BROKER_REJECTED',
      reason: 'The broker did not accept this order.',
    })
    expect(await lastMoveOf(order.id)).toMatchObject({
      toState: 'rejected',
      reason: 'BROKER_REJECTED',
      detail: expect.objectContaining({ providerReason: 'R-17 price limit' }),
    })
    expect((await balancesOf(who)).USD.locked).toBe(0n)
  })

  it('books a cancel under our code, with the broker text in the detail', async () => {
    const who = await trader(100_00n)
    brokerProvider.override(
      scriptedBroker({
        status: 'accepted',
        fills: [],
        reason: 'R-17 price limit',
      })
    )
    const order = await placed(who, limitBuy)
    await work()
    expect((await cancel(who, order.id)).status).toBe(202)
    await work()
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      reasonCode: 'CANCELLED_BY_CUSTOMER',
    })
    expect(await lastMoveOf(order.id)).toMatchObject({
      reason: 'CANCELLED_BY_CUSTOMER',
      detail: expect.objectContaining({ providerReason: 'R-17 price limit' }),
    })
  })
})

describe('a fill the broker reports twice in one answer', () => {
  it('is kept once, and the order moves on', async () => {
    const who = await trader(100_00n)
    const fill = { fillId: 'same', quantity: SHARE, price: 10_0000n }
    brokerProvider.override(
      scriptedBroker({ status: 'partially_filled', fills: [fill, fill] })
    )
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '2',
      limitPrice: '10.00',
    })
    await work()
    await advance(5)
    const partly = await show(who, order.id)
    expect(partly.order).toMatchObject({
      state: 'partially_filled',
      filledQuantity: '1.000000',
      filledAmount: '10.00',
    })
    expect(partly.fills).toHaveLength(1)

    expect((await cancel(who, order.id)).status).toBe(202)
    await work()
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      filledQuantity: '1.000000',
    })
  })
})

describe('an answer of the broker taken in again', () => {
  const answerOf = async (orderId: string, answer: BrokerOrderStatus) => {
    const fill = { fillId: 'exec-7', quantity: SHARE, price: 10_0000n }
    const broker = scriptedBroker({ status: answer, fills: [fill] })
    return broker.getOrder(`scripted:${orderId}`, clock)
  }
  const fillsOfOrder = (db: TestDb['db'] | Tx, orderId: string) =>
    db.select().from(orderFills).where(eq(orderFills.orderId, orderId))
  const journalsAbout = async (references: string[]) =>
    (
      await t.db
        .select({ kind: ledgerJournals.kind })
        .from(ledgerJournals)
        .where(inArray(ledgerJournals.reference, references))
    )
      .map((journal) => journal.kind)
      .sort()

  it('gives its fill the same id after a run that was lost, and posts it once', async () => {
    const who = await trader(100_00n)
    brokerProvider.override(scriptedBroker({ status: 'accepted', fills: [] }))
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '2',
      limitPrice: '10.00',
    })
    await work()

    // The first run takes the answer in, and is lost before its commit
    const partly = await answerOf(order.id, 'partially_filled')
    let lost: string[] = []
    await expect(
      withTx(t.db, async (tx) => {
        await applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, partly)
        lost = (await fillsOfOrder(tx, order.id)).map((fill) => fill.id)
        throw new Error('the worker stopped')
      })
    ).rejects.toThrow('the worker stopped')
    expect(lost).toHaveLength(1)
    expect(await fillsOfOrder(t.db, order.id)).toEqual([])

    // The next one, the same answer once more, and then the end
    const answers = [
      partly,
      partly,
      await answerOf(order.id, 'cancelled'),
    ] as const
    for (const answer of answers) {
      await withTx(t.db, async (tx) =>
        applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, answer)
      )
    }

    const fills = await fillsOfOrder(t.db, order.id)
    expect(fills.map((fill) => fill.id)).toEqual(lost)
    expect(await journalsAbout([order.id, ...lost])).toEqual([
      'trade.buy.filled',
      'trade.buy.locked',
      'trade.buy.released',
      'trade.settled',
    ])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 90_00n, pending: 0n, locked: 0n },
      ACME: { available: SHARE, pending: 0n, locked: 0n },
    })
  })
})

describe('a report from the broker that breaks the rules', () => {
  it('refuses a rejection that carries a fill, and posts nothing', async () => {
    // The drain logs each failed attempt, and this one fails on purpose
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const who = await trader(100_00n)
    const fill = { quantity: SHARE, price: 10_0000n }
    const broker = scriptedBroker({ status: 'rejected', fills: [fill] })
    brokerProvider.override(broker)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '2',
      limitPrice: '10.00',
    })
    await work()
    await advance(5)

    // A broker refuses an order whole, before any of it fills. The poll
    // fails and is tried again; nothing lands in the ledger
    const held = await show(who, order.id)
    expect(held.order).toMatchObject({
      state: 'submitted',
      filledQuantity: '0.000000',
    })
    expect(held.fills).toEqual([])
    expect((await balancesOf(who)).ACME).toBeUndefined()
    const poll = (await eventsOf(order.id)).at(-1)
    expect(poll).toMatchObject({ type: 'order.poll', status: 'pending' })
    expect(poll?.attempts).toBeGreaterThan(0)

    // Once the broker says what really happened, the poll takes it in
    broker.script = { status: 'cancelled', fills: [fill] }
    await retryNow()
    await work()
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      filledQuantity: '1.000000',
      filledAmount: '10.00',
    })
  })
})

describe('a poll that died', () => {
  it('holds back every later poll of its order, and the next once it is requeued', async () => {
    // The drain logs each failed attempt, and these fail on purpose
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fill = { quantity: SHARE, price: 10_0000n }
    // A rejection with a fill is refused, so every poll fails
    const broker = scriptedBroker({ status: 'rejected', fills: [fill] })
    brokerProvider.override(broker)
    const who = await trader(100_00n)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: '10.00',
    })
    await work()
    await advance(5)

    // Its last attempt used up, as after an hour or two of failures
    const poll = (await eventsOf(order.id)).at(-1)!
    expect(poll.type).toBe('order.poll')
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.eventId, poll.eventId))

    // Thirty sweeps later there is still one poll, the dead one
    for (let sweep = 0; sweep < 30; sweep += 1) {
      clock = new Date(clock.getTime() + 60_000)
      await work()
    }
    expect(
      (await eventsOf(order.id)).map((event) => [event.type, event.status])
    ).toEqual([
      ['order.created', 'done'],
      ['order.poll', 'dead'],
    ])

    broker.script = { status: 'filled', fills: [fill] }
    await requeueDead(t.db, {
      eventId: poll.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await work()
    expect((await show(who, order.id)).order.state).toBe('filled')
  })
})

describe('the end of polling', () => {
  const sweptOf = (result: Awaited<ReturnType<typeof work>>) =>
    result.sweepers.find((sweeper) => sweeper.name === 'orders.poll')

  it('cancels the rest of a market order still open after 15 minutes, and gives it back', async () => {
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '2.77',
    })
    const sentAt = clock
    await work()
    await advance(DELAY_SECONDS + 5)
    const open = await show(who, order.id)
    expect(open.order.state).toBe('partially_filled')
    // While it is open, it says when the rest is cancelled
    expect(open.timeline.at(-1)?.description).toMatch(
      /cancelled after 15 minutes/
    )

    // Still open at 14 minutes
    await advance(14 * 60 - DELAY_SECONDS - 5)
    expect((await show(who, order.id)).order.state).toBe('partially_filled')

    await advance(60)
    const done = await show(who, order.id)
    expect(done.order).toMatchObject({
      state: 'cancelled',
      group: 'closed',
      reasonCode: 'MARKET_TIME_ENDED',
      reason:
        'The order was still open 15 minutes after it was placed, so the rest of it was cancelled.',
      filledQuantity: '1.385000',
      cancelRequested: false,
    })
    // Once it ended, the earlier steps are no longer told as open
    const partly = done.timeline.find(
      (entry) => entry.title === 'Partly filled'
    )
    expect(partly?.description).not.toMatch(/still open|cancelled after/)
    expect(partly?.tone).toBe('done')
    const cost = orderNotional('buy', {
      symbol: 'ORBT',
      quantity: 1_385_000n,
      price: simulatedPriceAt(
        'ORBT',
        new Date(sentAt.getTime() + DELAY_SECONDS * 1000)
      ),
    })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 1_000_00n - cost, pending: 0n, locked: 0n },
      ORBT: { available: 1_385_000n, pending: 0n, locked: 0n },
    })
  })

  it('stops asking about an order two days old, and counts it for a person', async () => {
    const who = await trader(100_00n)
    // A broker that never says anything final
    const broker = scriptedBroker({ status: 'accepted', fills: [] })
    brokerProvider.override(broker)
    const order = await placed(who, {
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: '10.00',
    })
    await work()
    await advance(LIMIT_ORDER_LIFETIME_MS / 1000)
    const polls = async () =>
      (await eventsOf(order.id)).filter((event) => event.type === 'order.poll')
        .length
    const before = await polls()
    expect(sweptOf(await work())).toMatchObject({ stuck: 0 })

    // Two days after it was placed
    clock = new Date(clock.getTime() + LIMIT_ORDER_LIFETIME_MS)
    for (let sweep = 0; sweep < 5; sweep += 1) {
      clock = new Date(clock.getTime() + 60_000)
      expect(sweptOf(await work())).toMatchObject({ handled: 0, stuck: 1 })
    }
    expect(await polls()).toBe(before)
    expect((await show(who, order.id)).order.state).toBe('submitted')

    // Taking in where the broker says it stands ends nothing: it is open
    await withTx(t.db, async (tx) => {
      const locked = await lockOrder(tx, order.id)
      const report = await brokerProvider
        .get()
        .getOrder(locked!.providerRef!, clock)
      await applyBrokerOrder(tx, locked!, report)
    })
    expect((await show(who, order.id)).order.state).toBe('submitted')

    // An engineer ends it with the runbook's script: cancel at the
    // broker under the cancel's key, then take in the broker's answer
    const keys: string[] = []
    const cancelAtBroker = broker.cancelOrder
    broker.cancelOrder = (input) => {
      keys.push(input.key)
      return cancelAtBroker(input)
    }
    await withTx(t.db, async (tx) => {
      const locked = await lockOrder(tx, order.id)
      const report = await brokerProvider.get().cancelOrder({
        ref: locked!.providerRef!,
        key: providerKey('order-cancel', locked!.id),
        now: clock,
      })
      await applyBrokerOrder(tx, locked!, report)
    })
    expect(keys).toEqual([`order-cancel:${order.id}`])
    expect((await show(who, order.id)).order.state).toBe('cancelled')
    expect((await balancesOf(who)).USD).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
    expect(sweptOf(await work())).toMatchObject({ stuck: 0 })
  })

  it('counts a market order past its end behind a dead poll for a person', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fill = { quantity: SHARE, price: 10_0000n }
    const broker = scriptedBroker({ status: 'rejected', fills: [fill] })
    brokerProvider.override(broker)
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    await work()
    await advance(5)
    const poll = (await eventsOf(order.id)).at(-1)!
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.eventId, poll.eventId))

    clock = new Date(clock.getTime() + 10 * 60_000)
    expect(sweptOf(await work())).toMatchObject({ stuck: 0 })
    clock = new Date(clock.getTime() + 6 * 60_000)
    expect(sweptOf(await work())).toMatchObject({ handled: 0, stuck: 1 })

    broker.script = { status: 'filled', fills: [fill] }
    await requeueDead(t.db, {
      eventId: poll.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await work()
    expect((await show(who, order.id)).order.state).toBe('filled')
  })
})

describe('reading one order', () => {
  it('reads the row, its fills and its moves at one moment, so they never disagree', async () => {
    const who = await trader(100_00n)
    const fill = { quantity: SHARE, price: 10_0000n }
    brokerProvider.override(scriptedBroker({ status: 'filled', fills: [fill] }))
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: '10.00',
    })
    await work()
    // The order fills after its row and fills are read, before its moves
    betweenReads.run = () =>
      withTx(t.db, (tx) =>
        pollOrder(tx, {
          id: 0n,
          eventId: crypto.randomUUID(),
          aggregateType: 'order',
          aggregateId: order.id,
          type: 'order.poll',
          payload: { orderId: order.id },
          attempt: 1,
          requeues: 0,
          createdAt: clock,
        })
      )
    const caught = await show(who, order.id)
    expect(betweenReads.run).toBeNull()
    expect(caught.order.state).toBe('submitted')
    expect(caught.fills).toEqual([])
    expect(caught.timeline.map((entry) => entry.title)).not.toContain('Filled')

    const after = await show(who, order.id)
    expect(after.order.state).toBe('filled')
    expect(after.fills).toHaveLength(1)
    expect(after.timeline.at(-1)).toMatchObject({ title: 'Filled' })
  })
})

describe('a step run again under another event', () => {
  /** An event of the order, with an id of its own each time. */
  const eventFor = (orderId: string, type: string): OutboxEvent => ({
    id: 0n,
    eventId: crypto.randomUUID(),
    aggregateType: 'order',
    aggregateId: orderId,
    type,
    payload: { orderId },
    attempt: 1,
    requeues: 0,
    createdAt: clock,
  })

  /**
   * Runs a handler as a run that called the broker and then crashed
   * before it committed, then again under a new event, as a requeue or
   * a resume would.
   */
  async function crashThenRunAgain(
    handler: OutboxHandler,
    orderId: string,
    type: string
  ) {
    await expect(
      withTx(t.db, async (tx) => {
        await handler(tx, eventFor(orderId, type))
        throw new Error('crashed after the call')
      })
    ).rejects.toThrow('crashed after the call')
    await withTx(t.db, (tx) => handler(tx, eventFor(orderId, type)))
  }

  /** The mock broker, with the keys it was called with written down. */
  function countingBroker() {
    const real = createMockBroker({ delaySeconds: () => DELAY_SECONDS })
    const keys = { place: [] as string[], cancel: [] as string[] }
    brokerProvider.override({
      ...real,
      placeOrder: (input) => {
        keys.place.push(input.key)
        return real.placeOrder(input)
      },
      cancelOrder: (input) => {
        keys.cancel.push(input.key)
        return real.cancelOrder(input)
      },
    })
    return keys
  }

  it('hands the order to the broker once, under a key of the order and the step', async () => {
    const keys = countingBroker()
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    await crashThenRunAgain(submitOrder, order.id, 'order.created')
    expect(keys.place).toEqual([
      `order-submit:${order.id}`,
      `order-submit:${order.id}`,
    ])
    expect((await show(who, order.id)).order.state).toBe('submitted')

    await work()
    await advance(DELAY_SECONDS + 5)
    expect((await show(who, order.id)).order.state).toBe('filled')
  })

  it('asks the broker to cancel once, under a key of the order and the step', async () => {
    const keys = countingBroker()
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: priceText(priceBand('NOVA').low - 1n),
    })
    await work()
    expect((await cancel(who, order.id)).status).toBe(202)
    await crashThenRunAgain(
      cancelOrderAtBroker,
      order.id,
      'order.cancel_requested'
    )
    // The end of a market order's time is the same step: a cancel
    expect(keys.cancel).toEqual([
      `order-cancel:${order.id}`,
      `order-cancel:${order.id}`,
    ])
    expect((await show(who, order.id)).order.state).toBe('cancelled')
    // The cancel event the route appended finds the order ended
    await work()
  })

  it('ends a market order at the broker under the cancel key', async () => {
    const keys = countingBroker()
    const who = await trader(1_000_00n)
    const order = await placed(who, {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '2.77',
    })
    await work()
    await advance(DELAY_SECONDS + 5)
    expect((await show(who, order.id)).order.state).toBe('partially_filled')
    await crashThenRunAgain(endMarketOrder, order.id, 'order.time_ended')
    expect(keys.cancel).toEqual([
      `order-cancel:${order.id}`,
      `order-cancel:${order.id}`,
    ])
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      reasonCode: 'MARKET_TIME_ENDED',
    })
  })
})

describe('refusals', () => {
  it('refuses a buy for more dollars than are available, and keeps nothing', async () => {
    const who = await trader(10_00n)
    const response = await place(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('ORDER_INSUFFICIENT_FUNDS')
    expect(
      await t.db
        .select()
        .from(orders)
        .where(eq(orders.customerId, who.customer.id))
    ).toEqual([])
    expect((await balancesOf(who)).USD).toEqual({
      available: 10_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('refuses a sell of shares the customer does not have', async () => {
    const who = await trader(10_00n)
    const response = await place(who, {
      symbol: 'NOVA',
      side: 'sell',
      type: 'market',
      quantity: '1',
    })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('ORDER_INSUFFICIENT_SHARES')
  })

  it('says the highest limit price in dollars when a limit price is over it', async () => {
    const who = await trader(10_00n)
    const response = await place(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: '1000000.0001',
    })
    expect(response.status).toBe(422)
    expect((await problemOf(response)).errors).toEqual([
      {
        path: 'limitPrice',
        message: 'A limit price is more than zero and at most $1,000,000',
      },
    ])
  })

  it('refuses a size outside the limits and a limit order with no price', async () => {
    const who = await trader(10_00n)
    for (const [body, path] of [
      [
        { symbol: 'ACME', side: 'buy', type: 'market', quantity: '0.001' },
        'quantity',
      ],
      [
        { symbol: 'ACME', side: 'buy', type: 'market', quantity: '1000.01' },
        'quantity',
      ],
      [
        { symbol: 'ACME', side: 'buy', type: 'limit', quantity: '1' },
        'limitPrice',
      ],
      [
        {
          symbol: 'ACME',
          side: 'buy',
          type: 'market',
          quantity: '1',
          limitPrice: '1.00',
        },
        'limitPrice',
      ],
      [
        { symbol: 'ACME', side: 'buy', type: 'market', quantity: '1.0000001' },
        'quantity',
      ],
    ] as const) {
      const response = await place(who, body as OrderBody)
      expect(response.status, JSON.stringify(body)).toBe(422)
      const problem = await problemOf(response)
      expect(problem.code).toBe('VALIDATION_FAILED')
      expect(problem.errors?.map((error) => error.path)).toEqual([path])
    }
  })
})

describe('idempotency', () => {
  it('makes one order and one lock of 20 requests sent at once with one key', async () => {
    const who = await trader(1_000_00n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'NOVA',
      side: 'buy',
      type: 'market',
      quantity: '1',
    }
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => place(who, body, key))
    )
    const statuses = responses.map((response) => response.status)
    for (const status of statuses) expect([201, 409]).toContain(status)
    const ids = new Set<string>()
    for (const response of responses) {
      if (response.status === 201) {
        ids.add(((await response.json()) as { order: ApiOrder }).order.id)
      } else {
        expect((await problemOf(response)).code).toBe('IDEMPOTENCY_IN_PROGRESS')
      }
    }
    expect(ids.size).toBe(1)

    const rows = await t.db
      .select()
      .from(orders)
      .where(eq(orders.customerId, who.customer.id))
    expect(rows).toHaveLength(1)
    const locks = await t.db
      .select()
      .from(ledgerJournals)
      .where(
        and(
          eq(ledgerJournals.kind, 'trade.buy.locked'),
          eq(ledgerJournals.reference, rows[0].id)
        )
      )
    expect(locks).toHaveLength(1)
    expect((await balancesOf(who)).USD.locked).toBe(rows[0].lockedAmount)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers a key that a record with another id holds as spent, from the index on the key', async () => {
    const who = await trader(1_000_00n)
    const body: OrderBody = {
      symbol: 'NOVA',
      side: 'buy',
      type: 'market',
      quantity: '1',
    }
    expect((await place(who, body, crypto.randomUUID())).status).toBe(201)
    // A record from before ids were made from the key
    const key = crypto.randomUUID()
    const mine = eq(orders.customerId, who.customer.id)
    await t.db.update(orders).set({ idempotencyKey: key }).where(mine)

    const again = await place(who, body, key)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(
      await t.db.select({ id: orders.id }).from(orders).where(mine)
    ).toHaveLength(1)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers a key whose record was purged as spent, from the id of the order', async () => {
    const who = await trader(1_000_00n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'NOVA',
      side: 'buy',
      type: 'market',
      quantity: '1',
    }
    expect((await place(who, body, key)).status).toBe(201)
    // As the daily job does after 24 hours
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    const again = await place(who, body, key)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(
      await t.db
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.customerId, who.customer.id))
    ).toHaveLength(1)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers a purged key as spent, though the first order has locked the dollars', async () => {
    const who = await trader(10_01n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: '10.01',
    }
    brokerProvider.override(scriptedBroker({ status: 'cancelled', fills: [] }))
    expect((await place(who, body, key)).status).toBe(201)
    expect((await balancesOf(who)).USD.available).toBe(0n)
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    // Not "you do not have the dollars": the order went through
    const again = await place(who, body, key)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    // A new key is a new order, and that one is refused for the dollars
    const other = await place(who, body)
    expect(other.status).toBe(409)
    expect((await problemOf(other)).code).toBe('ORDER_INSUFFICIENT_FUNDS')

    await work()
    await advance(5)
  })

  it('takes the same key from another customer as another order', async () => {
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'NOVA',
      side: 'buy',
      type: 'market',
      quantity: '1',
    }
    const ids = new Set<string>()
    for (const who of [await trader(1_000_00n), await trader(1_000_00n)]) {
      const response = await place(who, body, key)
      expect(response.status).toBe(201)
      ids.add(((await response.json()) as { order: ApiOrder }).order.id)
    }
    expect(ids.size).toBe(2)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers the same key with another body with a conflict', async () => {
    const who = await trader(1_000_00n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '1',
    }
    expect((await place(who, body, key)).status).toBe(201)
    // The same request, written another way, is the same request
    expect((await place(who, { ...body, quantity: '1.000' }, key)).status).toBe(
      201
    )
    const other = await place(who, { ...body, quantity: '2' }, key)
    expect(other.status).toBe(409)
    expect((await problemOf(other)).code).toBe('IDEMPOTENCY_CONFLICT')

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers a replay of an order that was rejected since with 409, not the old 201', async () => {
    const who = await trader(1_000_00n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1.13',
    }
    const first = await place(who, body, key)
    expect(first.status).toBe(201)
    // Before it fails, a replay gets the stored answer
    const early = await place(who, body, key)
    expect(early.status).toBe(201)
    expect(early.headers.get('idempotent-replayed')).toBe('true')

    await work()
    await advance(DELAY_SECONDS + 5)
    const replay = await place(who, body, key)
    expect(replay.status).toBe(409)
    expect((await problemOf(replay)).code).toBe('IDEMPOTENCY_RESOURCE_CLOSED')
  })

  it('answers a replay of an order that filled in part and was cancelled since with its order, not 409', async () => {
    const who = await trader(1_000_00n)
    const key = crypto.randomUUID()
    const body: OrderBody = {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '2.77',
    }
    const first = await place(who, body, key)
    expect(first.status).toBe(201)
    const { order } = (await first.json()) as { order: ApiOrder }
    await work()
    await advance(DELAY_SECONDS + 5)
    expect((await cancel(who, order.id)).status).toBe(202)
    await work()
    expect((await show(who, order.id)).order).toMatchObject({
      state: 'cancelled',
      group: 'closed',
      filledQuantity: '1.385000',
    })

    // Part of it went through: "start again with a new key" would invite
    // a second buy of that part. The replay names the order instead.
    const replay = await place(who, body, key)
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(((await replay.json()) as { order: ApiOrder }).order.id).toBe(
      order.id
    )
  })
})

describe('reading orders and prices', () => {
  it('lists the orders of the customer by group, a page at a time', async () => {
    const who = await trader(2_000_00n)
    const other = await trader(2_000_00n)
    const rejected = await placed(who, {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '1.13',
    })
    clock = new Date(clock.getTime() + 1)
    const filled = await placed(who, {
      symbol: 'ORBT',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    clock = new Date(clock.getTime() + 1)
    const open = await placed(who, {
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: '1',
      limitPrice: priceText(priceBand('NOVA').low - 1n),
    })
    await placed(other, {
      symbol: 'NOVA',
      side: 'buy',
      type: 'market',
      quantity: '1',
    })
    await work()
    await advance(DELAY_SECONDS + 5)

    const list = async (query: string) => {
      const response = await request(
        listOrdersRoute,
        'GET',
        `/api/v1/orders${query}`,
        { cookie: who.cookie }
      )
      expect(response.status).toBe(200)
      return (await response.json()) as {
        orders: ApiOrder[]
        nextCursor: string | null
      }
    }
    const ids = (page: { orders: ApiOrder[] }) => page.orders.map((o) => o.id)

    expect(ids(await list(''))).toEqual([open.id, filled.id, rejected.id])
    expect(ids(await list('?group=open'))).toEqual([open.id])
    expect(ids(await list('?group=done'))).toEqual([filled.id])
    expect(ids(await list('?group=closed'))).toEqual([rejected.id])

    const first = await list('?limit=2')
    expect(ids(first)).toEqual([open.id, filled.id])
    expect(first.nextCursor).not.toBeNull()
    const second = await list(`?limit=2&cursor=${first.nextCursor}`)
    expect(ids(second)).toEqual([rejected.id])
    expect(second.nextCursor).toBeNull()

    // A limit is plain digits: no exponent, no hex, no blanks
    for (const limit of ['1e1', '0x10', '1.0', '%20', '0', '101']) {
      const refused = await request(
        listOrdersRoute,
        'GET',
        `/api/v1/orders?limit=${limit}`,
        { cookie: who.cookie }
      )
      expect(refused.status, limit).toBe(422)
    }

    const bad = await request(
      listOrdersRoute,
      'GET',
      '/api/v1/orders?cursor=nope',
      {
        cookie: who.cookie,
      }
    )
    expect(bad.status).toBe(422)

    // Times JavaScript reads and Postgres does not, in the old form of
    // the cursor and the new one. They used to answer 500.
    for (const at of [
      '-271821-04-20T00:00:00.000Z',
      '+275760-09-13T00:00:00.000Z',
      '0000-01-01T00:00:00.000Z',
    ]) {
      for (const text of [
        `${at}|${crypto.randomUUID()}`,
        JSON.stringify(['orders', at, crypto.randomUUID()]),
      ]) {
        const cursor = Buffer.from(text).toString('base64url')
        const crafted = await request(
          listOrdersRoute,
          'GET',
          `/api/v1/orders?cursor=${cursor}`,
          { cookie: who.cookie }
        )
        expect(crafted.status).toBe(422)
      }
    }

    // A cursor of the conversions list is not one of this list
    const conversionsCursor = Buffer.from(
      JSON.stringify(['conversions', open.createdAt, open.id])
    ).toString('base64url')
    expect(
      (
        await request(
          listOrdersRoute,
          'GET',
          `/api/v1/orders?cursor=${conversionsCursor}`,
          { cookie: who.cookie }
        )
      ).status
    ).toBe(422)

    // Another customer's order is not there for this one
    const response = await request(
      getOrderRoute,
      'GET',
      `/api/v1/orders/${open.id}`,
      { cookie: other.cookie, params: { orderId: open.id } }
    )
    expect(response.status).toBe(404)
    expect((await cancel(other, open.id)).status).toBe(404)

    // Clean up: the open one ends at its day
    await advance(LIMIT_ORDER_LIFETIME_MS / 1000 + 60)
  })

  it('lists the instruments with the price of the moment, and quotes one', async () => {
    const who = await trader()
    const response = await request(
      listInstrumentsRoute,
      'GET',
      '/api/v1/instruments',
      { cookie: who.cookie }
    )
    expect(response.status).toBe(200)
    const { instruments } = (await response.json()) as {
      instruments: components['schemas']['Instrument'][]
    }
    expect(instruments.map((instrument) => instrument.symbol)).toEqual([
      'ACME',
      'NOVA',
      'ORBT',
    ])
    expect(instruments[0]).toMatchObject({
      name: 'Acme Robotics',
      priceScale: 4,
      quantityScale: 6,
      quote: { price: priceText(simulatedPriceAt('ACME', clock)) },
    })

    const quote = await request(
      getQuoteRoute,
      'GET',
      '/api/v1/instruments/NOVA/quote',
      { cookie: who.cookie, params: { symbol: 'NOVA' } }
    )
    expect(await quote.json()).toMatchObject({
      symbol: 'NOVA',
      price: priceText(simulatedPriceAt('NOVA', clock)),
    })
    const unknown = await request(
      getQuoteRoute,
      'GET',
      '/api/v1/instruments/USD/quote',
      { cookie: who.cookie, params: { symbol: 'USD' } }
    )
    expect(unknown.status).toBe(422)
  })
})
