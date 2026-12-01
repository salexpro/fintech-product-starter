import { isOrderFinal } from '~domain/orders/order'
import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getOrderContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  fillsOf,
  fillView,
  findCustomerOrder,
  ORDER_AGGREGATE,
  orderTimeline,
  orderView,
} from '~server/orders'
import { timelineOf } from '~server/transitions/record'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getOrderContract)(async ({
  db,
  session,
  params,
}) => {
  const customer = await requireCustomer(db, session)
  // The row, its fills and its moves at one moment, so the card, the
  // fills and the timeline never disagree. A read route gets the pool.
  const read = await readSnapshot(db as Db, async (tx) => {
    const order = await findCustomerOrder(tx, customer.id, params.orderId)
    if (!order) return null
    const fills = await fillsOf(tx, order.id)
    const transitions = await timelineOf(tx, ORDER_AGGREGATE, order.id)
    return { order, fills, transitions }
  })
  if (!read) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no order with this id.',
    })
  }
  const { order, fills, transitions } = read
  // Someone is watching an order that is still open: keep it moving
  if (!isOrderFinal(order.state)) kickBackgroundWork()

  return {
    status: 200,
    body: {
      order: orderView(order),
      fills: fills.map(fillView),
      timeline: orderTimeline(order, transitions),
    },
  }
})
