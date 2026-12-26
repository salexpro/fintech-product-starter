import 'server-only'

import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { timelineOf } from '~server/transitions/record'

import { ORDER_AGGREGATE } from './events'
import { fillsOf, findCustomerOrder, type Order } from './store'
import { fillView, orderTimeline, orderView } from './view'

/**
 * One order of a customer with its fills and its timeline, as the API
 * sends them, and the row itself for the caller's own decisions. Null
 * when the customer has none with this id.
 *
 * The row, its fills and its moves are read at one moment (readSnapshot),
 * so the card, the fills and the timeline never disagree.
 */
export function orderDetail(db: Db, customerId: string, orderId: string) {
  return readSnapshot(db, async (tx) => {
    const order: Order | null = await findCustomerOrder(tx, customerId, orderId)
    if (!order) return null
    const fills = await fillsOf(tx, order.id)
    const transitions = await timelineOf(tx, ORDER_AGGREGATE, order.id)
    return {
      order,
      view: {
        order: orderView(order),
        fills: fills.map(fillView),
        timeline: orderTimeline(order, transitions),
      },
    }
  })
}
