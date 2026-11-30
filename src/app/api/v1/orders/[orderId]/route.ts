import { isOrderFinal } from '~domain/orders/order'
import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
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
  const order = await findCustomerOrder(db, customer.id, params.orderId)
  if (!order) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no order with this id.',
    })
  }
  // Someone is watching an order that is still open: keep it moving
  if (!isOrderFinal(order.state)) kickBackgroundWork()

  const [fills, transitions] = await Promise.all([
    fillsOf(db, order.id),
    timelineOf(db, ORDER_AGGREGATE, order.id),
  ])
  return {
    status: 200,
    body: {
      order: orderView(order),
      fills: fills.map(fillView),
      timeline: orderTimeline(order, transitions),
    },
  }
})
