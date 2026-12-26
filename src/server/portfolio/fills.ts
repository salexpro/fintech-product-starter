import 'server-only'

import { eq, sql } from 'drizzle-orm'

import type { InstrumentSymbol } from '~domain/money/assets'
import type { CostFill } from '~domain/portfolio'
import type { Executor } from '~server/db/client'
import { orderFills, orders } from '~server/db/schema'

/**
 * The fills behind the shares a customer holds: for each share, those since
 * the position was last zero, oldest first. What the shares have cost is
 * worked out from them (costOf).
 *
 * They are in the order the broker made them. Of the same moment a buy comes
 * first, since nobody sells what they do not have.
 *
 * It reads the orders of one customer and finds the fills of each, both by
 * an index.
 */
export async function fillsSinceZero(
  db: Executor,
  customerId: string
): Promise<Map<InstrumentSymbol, CostFill[]>> {
  const inOrder = sql`(partition by ${orders.symbol}
    order by ${orderFills.executedAt}, ${orders.side}, ${orderFills.id}
    rows unbounded preceding)`
  const every = db
    .select({
      symbol: orders.symbol,
      side: orders.side,
      quantity: orderFills.quantity,
      amount: orderFills.amount,
      place: sql<number>`row_number() over ${inOrder}`.as('place'),
      held: sql`sum(case ${orders.side} when 'buy' then ${orderFills.quantity}
        else -${orderFills.quantity} end) over ${inOrder}`.as('held'),
    })
    .from(orders)
    .innerJoin(orderFills, eq(orderFills.orderId, orders.id))
    .where(eq(orders.customerId, customerId))
    .as('every_fill')
  const withZero = db
    .select({
      symbol: every.symbol,
      side: every.side,
      quantity: every.quantity,
      amount: every.amount,
      place: every.place,
      lastZero: sql`max(${every.place}) filter (where ${every.held} = 0)
        over (partition by ${every.symbol})`.as('last_zero'),
    })
    .from(every)
    .as('with_zero')

  const rows = await db
    .select()
    .from(withZero)
    .where(sql`${withZero.place} > coalesce(${withZero.lastZero}, 0)`)
    .orderBy(withZero.symbol, withZero.place)
  const bySymbol = new Map<InstrumentSymbol, CostFill[]>()
  for (const { symbol, side, quantity, amount } of rows) {
    const fills = bySymbol.get(symbol) ?? []
    bySymbol.set(symbol, fills)
    fills.push({ side, quantity, amount })
  }
  return bySymbol
}
