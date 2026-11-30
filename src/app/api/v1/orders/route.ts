import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import type { Tx } from '~server/db/client'
import { requireCapability } from '~server/eligibility'
import { listOrdersContract, placeOrderContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  decodeOrderCursor,
  encodeOrderCursor,
  isOrderClosed,
  listCustomerOrders,
  orderView,
  placeOrder,
  withOrderProblems,
} from '~server/orders'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(placeOrderContract, {
  isResourceClosed: isOrderClosed,
})(async ({ request, requestId, now, session, body, db }) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCapability(tx, session, 'trade')
  const order = await withOrderProblems(() =>
    placeOrder(tx, {
      customerId: customer.id,
      symbol: body.symbol,
      side: body.side,
      type: body.type,
      quantity: body.quantity,
      limitPrice: body.limitPrice ?? null,
      idempotencyKey: request.headers.get(IDEMPOTENCY_KEY_HEADER),
      now,
      actor: { type: 'user', id: session.user.id },
      trigger: 'api',
      requestId,
    })
  )
  // Hands the order to the broker once this has committed
  kickBackgroundWork()
  return {
    status: 201,
    body: { order: orderView(order) },
    resource: { type: 'order', id: order.id },
  }
})

export const GET = defineRoute(listOrdersContract)(async ({
  db,
  session,
  query,
}) => {
  const customer = await requireCustomer(db, session)
  const after = query.cursor ? decodeOrderCursor(query.cursor) : null
  if (query.cursor && !after) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The cursor is not one this API gave out.',
      errors: [{ path: 'cursor', message: 'Not a cursor from this API' }],
    })
  }
  const page = await listCustomerOrders(db, {
    customerId: customer.id,
    group: query.group,
    after,
    limit: query.limit,
  })
  return {
    status: 200,
    body: {
      orders: page.orders.map(orderView),
      nextCursor: page.next ? encodeOrderCursor(page.next) : null,
    },
  }
})
