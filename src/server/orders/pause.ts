import 'server-only'

import { and, eq, inArray } from 'drizzle-orm'

import { ORDER_STATES_UNDER_WAY } from '~domain/customers/under-way'
import type { Tx } from '~server/db/client'
import { orders } from '~server/db/schema'
import { append } from '~server/outbox/append'

import { ORDER_AGGREGATE, ORDER_EVENTS } from './events'

/**
 * Has every open order of a customer cancelled, for an account that was
 * frozen: one `order.account_paused` event each, in the transaction of the
 * freeze. Returns how many.
 *
 * The caller holds the customer's row, so no order is placed meanwhile. One
 * that has not gone to the broker gets the event too: an earlier try may
 * have placed it there without an answer (endPausedOrder in progress.ts).
 */
export async function pauseOrders(
  tx: Tx,
  customer: { id: string; freezes: number }
): Promise<number> {
  const open = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.customerId, customer.id),
        inArray(orders.state, [...ORDER_STATES_UNDER_WAY])
      )
    )
    .orderBy(orders.createdAt, orders.id)
  for (const { id } of open) {
    await append(tx, {
      aggregateType: ORDER_AGGREGATE,
      aggregateId: id,
      type: ORDER_EVENTS.accountPaused,
      // Which freeze it was: another one, later, asks again
      key: `account_paused:${customer.freezes}`,
      payload: { orderId: id },
    })
  }
  return open.length
}
