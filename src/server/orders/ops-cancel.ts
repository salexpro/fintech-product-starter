import 'server-only'

import {
  ORDER_BROKER_ERROR_CODES,
  ORDER_OPS_ERROR_CODES,
  orderOpsGate,
  type OrderCancelNote,
  type OrderOpsAnswer,
} from '~domain/orders/ops-gate'
import { ORDER_ERROR_CODES } from '~domain/orders/order'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Tx } from '~server/db/client'
import { orders } from '~server/db/schema'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import {
  classifyProviderError,
  PROVIDER_ERROR_CODES,
} from '~server/providers/errors'

import { ORDER_AGGREGATE } from './events'
import { opsOrderView, type OpsOrderBody } from './ops-read'
import {
  customerRowOf,
  eventFlagsOf,
  recordOr404,
  type OpsViewer,
} from './ops-shared'
import { cancelAtBroker } from './progress'
import { lockOrder } from './store'

/**
 * A person in ops ends a stuck order at the broker: the route
 * POST /api/ops/v1/orders/{orderId}/cancel-at-broker.
 *
 * The broker is asked in the route's transaction, under the order's
 * lock, as the outbox handlers ask it. A dead event may hold the
 * order's later events back, so an event appended now would never run:
 * the request does the step itself, through the very function the
 * cancel handlers use (cancelAtBroker).
 */

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: Exclude<OrderOpsAnswer, { allowed: true }>) {
  switch (answer.reason) {
    case 'ORDER_NOT_OPEN':
      return new ApiProblem({
        status: 409,
        code: ORDER_ERROR_CODES.not_open,
        detail: answer.message,
      })
    case 'ORDER_NOT_AT_BROKER':
      return new ApiProblem({
        status: 409,
        code: ORDER_OPS_ERROR_CODES.not_at_broker,
        detail: answer.message,
      })
    case 'ORDER_STILL_POLLED':
      return new ApiProblem({
        status: 409,
        code: ORDER_OPS_ERROR_CODES.still_polled,
        detail: answer.message,
      })
    case 'ORDER_OWN_CUSTOMER':
      return new ApiProblem({
        status: 403,
        code: ORDER_OPS_ERROR_CODES.own_customer,
        detail: answer.message,
      })
    case 'ORDER_RESOLVE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
  }
}

/**
 * A failed call to the broker, as the API answers it. Only a failure of
 * the call itself: anything else, such as a report that breaks the
 * rules of an order, is a bug, and leaves as a 500 with its log line.
 */
function brokerFailureOf(error: unknown, orderId: string): ApiProblem | null {
  const failure = classifyProviderError(error)
  if (failure.code === PROVIDER_ERROR_CODES.unknown) return null
  console.error(
    JSON.stringify({
      event: 'ops.order.broker_cancel_failed',
      orderId,
      code: failure.code,
      retryable: failure.retryable,
      error: failure.message,
    })
  )
  return failure.retryable
    ? new ApiProblem({
        status: 503,
        code: ORDER_BROKER_ERROR_CODES.unavailable,
        detail:
          'The broker did not answer. Nothing changed here, and trying again is safe.',
        retryAfterSeconds: 5,
      })
    : new ApiProblem({
        status: 502,
        code: ORDER_BROKER_ERROR_CODES.refused,
        detail:
          'The broker refused the cancel. Nothing changed here. The log has its answer.',
      })
}

export interface CancelAtBrokerRequest {
  orderId: string
  expectedVersion: number
  note: OrderCancelNote
  viewer: OpsViewer
  auth: AuthAdapter
  /** The app's clock, the one the sweeper decides with. */
  now: Date
  requestId: string
}

/**
 * Ends a stuck order at the broker, in the route's transaction:
 *
 * 1. Lock the row, so this and any handler of the order happen one
 *    after the other. An order on the person's own account is then 404,
 *    as one that does not exist, before anything else is said of it.
 * 2. Compare the version the person looked at. An old copy is 409
 *    STALE_RECORD.
 * 3. Ask the gate, with the person's roles read again in this
 *    transaction: a role taken away since the request began is seen.
 * 4. Ask the broker to cancel, under `order-cancel:<orderId>`, and take
 *    in its answer (cancelAtBroker). A cancel the broker already took,
 *    from the customer or the end of a market order, is the same cancel
 *    and is not taken twice. A fill that came first stands, so the
 *    order can end filled. The move, its transition and its audit row
 *    are applyBrokerOrder's, as for any answer of the broker.
 * 5. Write an audit row at high severity: who asked, and why.
 *
 * The caller starts background work once this returns.
 */
export async function cancelOrderAtBrokerRequest(
  tx: Tx,
  input: CancelAtBrokerRequest
): Promise<OpsOrderBody> {
  const order = recordOr404(await lockOrder(tx, input.orderId), 'order')
  // Before anything else: an order on the person's own account does not
  // exist to them, so nothing may tell them its version or its state
  const customer = await customerRowOf(tx, order.customerId)
  if (customer.userId === input.viewer.id) recordOr404(null, 'order')
  assertFresh(order.version, input.expectedVersion)

  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = { id: input.viewer.id, permissions }
  // Under the row's lock, so no sweeper appends to the order meanwhile
  const events = await eventFlagsOf(tx, {
    table: orders,
    idColumn: orders.id,
    aggregateType: ORDER_AGGREGATE,
    id: order.id,
  })
  const answer = orderOpsGate({
    order,
    deadEvent: events.dead,
    now: input.now,
    permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
  }).cancelAtBroker
  if (!answer.allowed) throw refusalOf(answer)

  try {
    await cancelAtBroker(tx, order)
  } catch (error) {
    throw brokerFailureOf(error, order.id) ?? error
  }

  // As the broker's answer left it, still under the lock
  const after = (await lockOrder(tx, order.id))!
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'orders.order.broker_cancel_sent',
    entity: { type: 'order', id: order.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { state: order.state, version: order.version },
    after: {
      state: after.state,
      version: after.version,
      reason: after.reasonCode,
      note: input.note,
      customerId: order.customerId,
      symbol: order.symbol,
      side: order.side,
    },
  })
  return opsOrderView(tx, {
    order: after,
    auth: input.auth,
    viewer,
    now: input.now,
  })
}
