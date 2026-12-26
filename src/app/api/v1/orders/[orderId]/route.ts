import { isOrderFinal } from '~domain/orders/order'
import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { getOrderContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { orderDetail } from '~server/orders'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getOrderContract)(async ({
  db,
  session,
  params,
}) => {
  const customer = await requireCustomer(db, session)
  // A read route gets the pool, so the detail can take a snapshot of its
  // own: the row, its fills and its moves then always agree
  const detail = await orderDetail(db as Db, customer.id, params.orderId)
  if (!detail) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no order with this id.',
    })
  }
  // Someone is watching an order that is still open: keep it moving
  if (!isOrderFinal(detail.order.state)) kickBackgroundWork()

  return { status: 200, body: detail.view }
})
