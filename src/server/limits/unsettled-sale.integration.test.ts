import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import type { OrderSide } from '~domain/orders/order'
import { lockCustomerMoney } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { customers, orderFills, orders } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import { placeOrder } from '~server/orders/place'
import { applyBrokerOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import {
  createTestCustomer,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { customersBelowZero } from '~test/setup/test-ledger'
import { doneOrWaitingOnLock } from '~test/support/lock-wait'
import { scansOf } from '~test/support/query-plan'

import { limitsOf } from './room'

// Money from a sale of shares, from the fill to the day the broker pays, on
// a real Postgres. The rule is tested without a database in
// src/domain/limits/room.test.ts.

const SHARE = 1_000_000n
const DAY = 86_400_000

/** A Friday, and the Monday on which the broker pays. */
const FRIDAY = new Date('2026-03-06T15:30:00.000Z')
const MONDAY = new Date('2026-03-09T14:00:00.000Z')

let t: TestDb
let clock = FRIDAY

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    depositHoldDays: 5,
    now: () => clock,
  })
})
beforeEach(() => {
  clock = FRIDAY
})
afterEach(async () => {
  expect((await health(t.db)).ok).toBe(true)
  expect(await customersBelowZero(t)).toEqual([])
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t?.close()
})

const system = { type: 'system' } as const

/** Somebody known for long, with 10 NOVA and these dollars. */
async function investor(cents: bigint): Promise<string> {
  const { id } = await createTestCustomer(t)
  await t.db
    .update(customers)
    .set({ verifiedAt: new Date(FRIDAY.getTime() - 100 * DAY) })
    .where(eq(customers.id, id))
  await fundTestShares(t, id, 10n * SHARE)
  if (cents > 0n) await fundTestCustomer(t, id, cents)
  return id
}

/** An order at a price of four decimals, which the broker has. */
async function order(
  customerId: string,
  side: OrderSide,
  quantity: bigint,
  limitPrice: bigint
) {
  const { id } = await withTx(t.db, (tx) =>
    placeOrder(tx, {
      customerId,
      symbol: 'NOVA',
      side,
      type: 'limit',
      quantity,
      limitPrice,
      now: clock,
      actor: system,
      trigger: 'manual',
    })
  )
  await t.db
    .update(orders)
    .set({ state: 'submitted', providerRef: `at-broker:${id}` })
    .where(eq(orders.id, id))
  return id
}

/** The broker says that all of an order filled, at the price it asked for. */
const fill = (orderId: string, settlesAt = MONDAY): Promise<void> =>
  withTx(t.db, async (tx) => {
    const asked = (await lockOrder(tx, orderId))!
    await applyBrokerOrder(tx, asked, {
      ref: asked.providerRef!,
      status: 'filled',
      reason: null,
      fills: [
        {
          fillId: 'one',
          quantity: asked.quantity,
          price: asked.limitPrice!,
          executedAt: clock,
          settlesAt,
        },
      ],
    })
  })

const withdraw = (customerId: string, amount: bigint) =>
  withTx(t.db, (tx) =>
    createWithdrawal(tx, {
      customerId,
      amount,
      fundingSourceId: 'fs_demo_checking',
      actor: system,
      now: clock,
    })
  )

const limits = (customerId: string) =>
  limitsOf(t.db, { customerId, now: clock })

async function refusal(attempt: Promise<unknown>) {
  try {
    await attempt
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error
    return { code: error.code, detail: error.message, room: error.room }
  }
  throw new Error('It was let through')
}

const dollarsOf = async (customerId: string) =>
  (await customerBalances(t.db, customerId)).find(
    ({ asset }) => asset.code === 'USD'
  )?.available ?? 0n

describe('money from a sale', () => {
  it('stays until the broker pays, to the cent, and buys other shares meanwhile', async () => {
    const jordan = await investor(942_74n)
    // 3 at 100.0033 are 300.0099, of which 300.00 are paid
    await fill(await order(jordan, 'sell', 3n * SHARE, 100_0033n))
    expect(await dollarsOf(jordan)).toBe(1_242_74n)
    expect(await limits(jordan)).toMatchObject({
      withdrawal: {
        room: {
          USD: {
            now: '942.74',
            stop: 'SALE_NOT_SETTLED',
            next: { at: MONDAY.toISOString(), more: '300.00' },
          },
        },
      },
      held: { amount: '0.00' },
      unsettled: { amount: '300.00', settlesAt: MONDAY.toISOString() },
    })
    expect(await refusal(withdraw(jordan, 942_75n))).toEqual({
      code: 'SALE_NOT_SETTLED',
      detail:
        '$300.00 from shares you sold has not settled yet. You can send $942.74 now. $300.00 more from March 9, 14:00 UTC.',
      room: {
        now: '942.74',
        stop: 'SALE_NOT_SETTLED',
        next: { at: MONDAY.toISOString(), more: '300.00' },
      },
    })
    await withdraw(jordan, 942_74n)

    // Two for 100.005 each. A buy is up to the cent: 200.01
    await fill(await order(jordan, 'buy', 2n * SHARE, 100_0050n))
    expect(await dollarsOf(jordan)).toBe(99_99n)
    expect(await refusal(withdraw(jordan, 1_00n))).toMatchObject({
      code: 'SALE_NOT_SETTLED',
      room: { now: '0.00', next: { more: '99.99' } },
    })

    clock = new Date(MONDAY.getTime() - 1)
    expect((await limits(jordan)).withdrawal.room.USD.now).toBe('0.00')
    clock = MONDAY
    expect((await limits(jordan)).unsettled).toEqual({
      amount: '0.00',
      settlesAt: null,
    })
    await withdraw(jordan, 99_99n)
    expect(await dollarsOf(jordan)).toBe(0n)
  })

  it('waits for the last of several sales, and gives each back on its day', async () => {
    const jordan = await investor(0n)
    clock = new Date(FRIDAY.getTime() - DAY)
    await fill(await order(jordan, 'sell', SHARE, 40_0000n), FRIDAY)
    clock = new Date(FRIDAY.getTime() - 1000)
    await fill(await order(jordan, 'sell', SHARE, 41_0000n))
    expect(await limits(jordan)).toMatchObject({
      withdrawal: { room: { USD: { now: '0.00', next: { more: '40.00' } } } },
      unsettled: { amount: '81.00', settlesAt: MONDAY.toISOString() },
    })
    clock = FRIDAY
    expect(await limits(jordan)).toMatchObject({
      withdrawal: { room: { USD: { now: '40.00', next: { more: '41.00' } } } },
      unsettled: { amount: '41.00', settlesAt: MONDAY.toISOString() },
    })
  })

  it('waits for the usual day when the version before this one wrote none', async () => {
    const jordan = await investor(0n)
    const sell = async () => {
      const id = await order(jordan, 'sell', SHARE, 40_0000n)
      await fill(id)
      await t.db
        .update(orderFills)
        .set({ settlesAt: null })
        .where(eq(orderFills.orderId, id))
    }
    // Last Friday, and today
    clock = new Date(FRIDAY.getTime() - 7 * DAY)
    await sell()
    clock = FRIDAY
    await sell()
    expect(await limits(jordan)).toMatchObject({
      withdrawal: { room: { USD: { now: '40.00', next: { more: '40.00' } } } },
      unsettled: { amount: '40.00', settlesAt: MONDAY.toISOString() },
    })
    clock = MONDAY
    expect((await limits(jordan)).withdrawal.room.USD.now).toBe('80.00')
  })

  it('is nobody else’s, and a buy holds nothing back', async () => {
    const jordan = await investor(500_00n)
    const sam = await investor(500_00n)
    await fill(await order(sam, 'sell', SHARE, 40_0000n))
    await fill(await order(jordan, 'buy', SHARE, 40_0000n))
    expect(await limits(jordan)).toMatchObject({
      withdrawal: { room: { USD: { now: '460.00', stop: 'BALANCE' } } },
      unsettled: { amount: '0.00', settlesAt: null },
    })
  })

  it('is found among the orders of a month, however many there were before', async () => {
    const [jordan, sam] = [await investor(0n), await investor(0n)]
    // One every 50 minutes, for a year
    for (const id of [jordan, sam]) {
      await t.pool.query(
        `with made as (
           insert into orders (customer_id, symbol, side, type, quantity,
               quote_price, worst_price, state, filled_quantity, filled_amount,
               created_at)
           select $1, 'NOVA', 'sell', 'market', 1000000, 1, 1, 'filled',
               1000000, 100, $2::timestamptz - n * interval '50 minutes'
             from generate_series(1, 10000) n
           returning id, created_at)
         insert into order_fills (order_id, quantity, price, amount,
             executed_at, settles_at, provider_fill_id)
         select id, 1000000, 1, 100, created_at,
             created_at + interval '1 day', 'one' from made`,
        [id, clock.toISOString()]
      )
    }
    await t.pool.query('analyze orders, order_fills')
    const inMonth = Math.floor((30 * 24 * 60 - 1) / 50)
    const scans = await scansOf(
      t,
      (db) => limitsOf(db, { customerId: jordan, now: clock }),
      'order_fills',
      { asIfLarge: true }
    )
    expect(scans).toEqual([
      {
        table: 'order_fills',
        index: 'order_fills_order_provider_fill_key',
        rows: inMonth,
      },
      { table: 'orders', index: 'orders_customer_created_idx', rows: inMonth },
    ])
  })

  it('does not stop a deposit', async () => {
    const jordan = await investor(0n)
    await fill(await order(jordan, 'sell', SHARE, 40_0000n))
    await withTx(t.db, (tx) =>
      createDeposit(tx, {
        customerId: jordan,
        amount: 100_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: clock,
      })
    )
  })
})

describe('a sale that fills while a withdrawal is asked for', () => {
  it('waits, so its dollars are never read without the day they settle', async () => {
    const jordan = await investor(100_00n)
    const sale = await order(jordan, 'sell', SHARE, 40_0000n)
    let isDone = false
    let filled: Promise<void> | undefined
    await withTx(t.db, async (tx) => {
      // As a withdrawal does, before it reads the sales and then the balance
      await lockCustomerMoney(tx, jordan)
      const read = () => limitsOf(tx, { customerId: jordan, now: clock })
      const before = await read()
      filled = fill(sale).then(() => {
        isDone = true
      })
      await doneOrWaitingOnLock(t, () => isDone)
      expect(await read()).toEqual(before)
    })
    await filled
    expect(await dollarsOf(jordan)).toBe(140_00n)
    expect((await limits(jordan)).withdrawal.room.USD.now).toBe('100.00')
  })

  it('never lets its money go with it', async () => {
    const codes: string[] = []
    for (let round = 0; round < 25; round += 1) {
      const jordan = await investor(100_00n)
      const sale = await order(jordan, 'sell', SHARE, 40_0000n)
      const [, { code }] = await Promise.all([
        fill(sale),
        refusal(withdraw(jordan, 100_01n)),
      ])
      codes.push(code)
    }
    // Before the sale there is not so much, and after it, it has to stay
    const either = ['INSUFFICIENT_FUNDS', 'SALE_NOT_SETTLED']
    expect(codes.filter((code) => !either.includes(code))).toEqual([])
  })
})
