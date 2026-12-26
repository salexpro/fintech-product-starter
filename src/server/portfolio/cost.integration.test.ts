import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { InstrumentSymbol } from '~domain/money/assets'
import type { OrderSide } from '~domain/orders/order'
import { costOf, type CostFill } from '~domain/portfolio'
import type { Db } from '~server/db/client'
import { orderFills, orders } from '~server/db/schema'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { dice } from '~test/support/flow-simulation'
import { scansOf } from '~test/support/query-plan'

import { fillsSinceZero } from './fills'

// Which fills the cost of a share is worked out from, on a real Postgres.
// What it comes to is tested in src/domain/portfolio/cost.test.ts, and for a
// customer who trades through the routes in
// src/app/api/v1/portfolio/portfolio.integration.test.ts.

const SHARE = 1_000_000n
const START = Date.UTC(2026, 2, 2, 10)

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
})
afterAll(() => t?.close())

interface Traded extends CostFill {
  symbol: InstrumentSymbol
  /** Seconds after the start. */
  at: number
}

/** Writes an order for each fill, in the order given, whenever it filled. */
async function traded(customerId: string, fills: readonly Traded[]) {
  for (const { symbol, side, quantity, amount, at } of fills) {
    const filledAt = new Date(START + at * 1000)
    const [order] = await t.db
      .insert(orders)
      .values({
        customerId,
        symbol,
        side,
        type: 'market',
        quantity,
        quotePrice: 1n,
        worstPrice: 1n,
        state: 'filled',
        filledQuantity: quantity,
        filledAmount: amount,
        lockedAmount: side === 'buy' ? amount : 0n,
      })
      .returning({ id: orders.id })
    await t.db.insert(orderFills).values({
      orderId: order.id,
      quantity,
      price: 1n,
      amount,
      executedAt: filledAt,
      providerFillId: 'one',
    })
  }
}

const fill = (
  at: number,
  side: OrderSide,
  shares: bigint,
  amount: bigint,
  symbol: InstrumentSymbol = 'ACME'
): Traded => ({ at, side, quantity: shares * SHARE, amount, symbol })
const asRead = ({ side, quantity, amount }: Traded): CostFill => ({
  side,
  quantity,
  amount,
})

describe('the fills behind the shares somebody holds', () => {
  it('are those since the position was last zero, for each share apart', async () => {
    const jordan = await createTestCustomer(t)
    const sam = await createTestCustomer(t)
    const [before, gone, first, sold, second] = [
      fill(1, 'buy', 2n, 200_00n),
      fill(2, 'sell', 2n, 220_00n),
      fill(3, 'buy', 3n, 330_00n),
      fill(5, 'sell', 1n, 120_00n),
      fill(7, 'buy', 1n, 100_00n),
    ]
    const other = fill(4, 'buy', 5n, 100_00n, 'ORBT')
    const emptied = [
      fill(4, 'buy', 1n, 40_00n, 'NOVA'),
      fill(6, 'sell', 1n, 41_00n, 'NOVA'),
    ]
    await traded(jordan.id, [before, gone, first, other, ...emptied])
    // Heard of in another order than the broker made them in
    await traded(jordan.id, [second, sold])
    await traded(sam.id, [fill(3, 'buy', 9n, 999_00n)])

    expect(await fillsSinceZero(t.db, jordan.id)).toEqual(
      new Map([
        ['ACME', [first, sold, second].map(asRead)],
        ['ORBT', [asRead(other)]],
      ])
    )
  })

  it('have a buy before a sale of the same moment', async () => {
    const { id } = await createTestCustomer(t)
    const [had, sold, bought] = [
      fill(1, 'buy', 1n, 100_00n),
      fill(2, 'sell', 1n, 110_00n),
      fill(2, 'buy', 1n, 120_00n),
    ]
    await traded(id, [had, sold, bought])
    // 220.00 for two, of which one was sold
    const fills = (await fillsSinceZero(t.db, id)).get('ACME')!
    expect(costOf(SHARE, fills)).toEqual({
      total: 110_00n,
      averagePrice: 110_0000n,
    })
  })

  it('give the same cost as every fill there ever was', async () => {
    const roll = dice(20_260_302)
    for (let round = 0; round < 15; round += 1) {
      const { id } = await createTestCustomer(t)
      const all: Traded[] = []
      let held = 0n
      for (let at = 1; at <= 25; at += 1) {
        const sells = held > 0n && roll() < 0.45
        const part = roll() < 0.4 ? held : (held * 333n) / 1_000n
        const quantity = sells ? part : BigInt(1 + Math.floor(roll() * 9e6))
        const amount = BigInt(1 + Math.floor(roll() * 900_00))
        if (quantity === 0n) continue
        held += sells ? -quantity : quantity
        const side = sells ? 'sell' : 'buy'
        all.push({ at, side, quantity, amount, symbol: 'NOVA' })
      }
      await traded(id, all)
      const read = (await fillsSinceZero(t.db, id)).get('NOVA') ?? []
      expect(costOf(held, read)).toEqual(costOf(held, all.map(asRead)))
      expect(all.map(asRead).slice(all.length - read.length)).toEqual(read)
    }
  })
})

describe('among 30,000 fills of other customers', () => {
  async function manyFills(count: number): Promise<string> {
    const { id } = await createTestCustomer(t)
    await t.pool.query(
      `with made as (
         insert into orders (customer_id, symbol, side, type, quantity,
             quote_price, worst_price, state, filled_quantity, filled_amount,
             locked_amount, created_at)
         select $1, (array['ACME','ORBT','NOVA'])[1 + n % 3], 'buy', 'market',
             1000000, 1, 1, 'filled', 1000000, 100, 100,
             $3::timestamptz + n * interval '1 minute'
           from generate_series(1, $2::int) n
         returning id, created_at)
       insert into order_fills (order_id, quantity, price, amount,
           executed_at, provider_fill_id)
       select id, 1000000, 1, 100, created_at, 'one' from made`,
      [id, count, new Date(START).toISOString()]
    )
    return id
  }

  it('the read meets those of its own customer and no other, by an index', async () => {
    for (let one = 0; one < 3; one += 1) await manyFills(10_000)
    const own = await manyFills(30)
    await t.pool.query('analyze orders, order_fills')

    const read = (db: Db) => fillsSinceZero(db, own)
    expect([...(await read(t.db)).values()].flat()).toHaveLength(30)
    expect(await scansOf(t, read, 'order_fills')).toEqual([
      {
        table: 'order_fills',
        index: 'order_fills_order_provider_fill_key',
        rows: 30,
      },
      { table: 'orders', index: 'orders_customer_created_idx', rows: 30 },
    ])
  })
})
