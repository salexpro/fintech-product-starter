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
import { lockCustomerMoney } from '~server/customers/customers'
import { orders } from '~server/db/schema'
import { journeyCheckOf, otherTourProblem } from '~server/demo/journeys'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import {
  brokerProvider,
  isBrokerOrderFinal,
  type BrokerOrder,
} from '~server/providers/broker'
import { classifyProviderError } from '~server/providers/errors'

import { ORDER_AGGREGATE } from './events'
import { opsOrderView, type OpsOrderBody } from './ops-read'
import {
  customerRowOf,
  eventFlagsOf,
  recordOr404,
  type OpsViewer,
} from './ops-shared'
import { applyBrokerOrder, askBrokerToCancel } from './progress'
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

/**
 * The later of two answers of the broker, with every fill either of them
 * names. The list of fills only grows (the broker's port), so the later
 * one should have them all. A broker whose reads lag behind can leave
 * one out, and to lose it would give back the money for shares that were
 * bought.
 */
function withEveryFill(first: BrokerOrder, later: BrokerOrder): BrokerOrder {
  const named = new Set(later.fills.map((fill) => fill.fillId))
  const missing = first.fills.filter((fill) => !named.has(fill.fillId))
  return { ...later, fills: [...missing, ...later.fills] }
}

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
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
    case 'ORDER_RESOLVE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
  }
}

/**
 * What the person is told when the broker took the cancel and only
 * reading the order back failed: in a way worth another try, and for
 * good, when sending again would only fail the same way.
 */
export const CANCEL_SENT_READ_FAILED =
  'The broker took the cancel, and reading the order back failed. Send it again: the same cancel goes under the same key, and its answer is read.'
export const CANCEL_SENT_READ_REFUSED =
  "The broker took the cancel, and refused to say where the order stands. Nothing changed here, and nothing reads the order again on its own: requeue its dead event if it has one, or ask an engineer. The log has the broker's answer."

/**
 * A failed call to the broker, as the API answers it. Only the call
 * goes through here: a failure to take its answer in, such as a lost
 * database connection or a report that breaks the rules of an order,
 * is ours, and leaves as a 500 with its log line.
 *
 * The step says which call failed. When the cancel itself failed,
 * nothing changed. When the broker took the cancel and reading the
 * order back failed, the cancel was sent, and the answer says so. A
 * failure worth another try says that sending again sends the same
 * cancel under the same key and reads its answer. One for good does not
 * ask the person to send again, and says nothing reads the order again
 * on its own: the sweeper leaves an order past its age alone, and a
 * dead event holds its polls back. Its dead event is requeued, if it has
 * one, or an engineer reads the order at the broker.
 *
 * With the ledger in TigerBeetle, taking the answer in can be refused with
 * LEDGER_AHEAD, when an earlier answer was lost on the way. Then the broker
 * has the cancel too, and nothing is saved here.
 */
function brokerFailureOf(
  error: unknown,
  orderId: string,
  step: 'cancel' | 'read'
): ApiProblem {
  const failure = classifyProviderError(error)
  console.error(
    JSON.stringify({
      event: 'ops.order.broker_cancel_failed',
      orderId,
      step,
      code: failure.code,
      retryable: failure.retryable,
      error: failure.message,
    })
  )
  const readFailed = step === 'read'
  return failure.retryable
    ? new ApiProblem({
        status: 503,
        code: ORDER_BROKER_ERROR_CODES.unavailable,
        detail: readFailed
          ? CANCEL_SENT_READ_FAILED
          : 'The broker did not answer. Nothing changed here, and trying again is safe.',
        retryAfterSeconds: 5,
      })
    : new ApiProblem({
        status: 502,
        code: ORDER_BROKER_ERROR_CODES.refused,
        detail: readFailed
          ? CANCEL_SENT_READ_REFUSED
          : 'The broker refused the cancel. Nothing changed here. The log has its answer.',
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
 * 4. Ask the broker to cancel, under `order-cancel:<orderId>`
 *    (askBrokerToCancel, the call cancelAtBroker makes), and take in
 *    its answer. A cancel the broker already took, from the customer or
 *    the end of a market order, is the same cancel and is not taken
 *    twice. A fill that came first stands, so the order can end filled.
 *    The move, its transition and its audit row are applyBrokerOrder's,
 *    as for any answer of the broker. An answer that is not final may
 *    be what the broker said to that earlier cancel, so the broker is
 *    asked where the order stands now, and both are taken in as one.
 *    Only a failure of a call to the broker is a broker failure.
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
  const viewer = {
    id: input.viewer.id,
    permissions,
    journey: input.viewer.journey,
  }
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
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'order',
      id: order.id,
    }),
  }).cancelAtBroker
  if (!answer.allowed) throw refusalOf(answer)

  // What the broker answers may touch the customer's money. Wait for that
  // now: once the broker has cancelled, giving up would say that nothing was
  // done
  await lockCustomerMoney(tx, order.customerId)

  let report: BrokerOrder
  try {
    report = await askBrokerToCancel(order)
  } catch (error) {
    throw brokerFailureOf(error, order.id, 'cancel')
  }
  if (!isBrokerOrderFinal(report.status)) {
    // A broker can answer a cancel it took before with what it said
    // then. Ask where the order stands now, so pressing again is not
    // the only way to learn that it ended. The two answers are taken in
    // as one, so the request posts once.
    let current: BrokerOrder
    try {
      current = await brokerProvider
        .get()
        .getOrder(order.providerRef!, getRouteRuntime().now())
    } catch (error) {
      throw brokerFailureOf(error, order.id, 'read')
    }
    report = withEveryFill(report, current)
  }
  await applyBrokerOrder(tx, order, report)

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
