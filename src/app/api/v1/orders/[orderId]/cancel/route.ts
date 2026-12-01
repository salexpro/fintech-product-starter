import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import type { Tx } from '~server/db/client'
import { cancelOrderContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  orderView,
  requestOrderCancel,
  withOrderProblems,
} from '~server/orders'
import { kickBackgroundWork } from '~server/work/kick'

/**
 * Stopping an order moves no money out, so a customer whose account is
 * restricted may still do it: only access to the customer account is
 * asked for (the record and the customer role, requireCustomer), not
 * the capability to trade.
 */
export const POST = defineRoute(cancelOrderContract)(async ({
  requestId,
  now,
  session,
  params,
  db,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCustomer(tx, session)
  const order = await withOrderProblems(() =>
    requestOrderCancel(tx, {
      customerId: customer.id,
      orderId: params.orderId,
      now,
      actor: { type: 'user', id: session.user.id },
      trigger: 'api',
      requestId,
    })
  )
  if (!order) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no order with this id.',
    })
  }
  kickBackgroundWork()
  return { status: 202, body: { order: orderView(order) } }
})
