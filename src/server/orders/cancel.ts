import 'server-only'

import { eq } from 'drizzle-orm'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import { isOrderFinal, ORDER_ERROR_CODES } from '~domain/orders/order'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { orders } from '~server/db/schema'
import { append } from '~server/outbox/append'

import { OrderRefusedError, ORDER_REFUSAL_COPY } from './errors'
import { ORDER_AGGREGATE, ORDER_EVENTS } from './events'
import { lockOrder, type Order } from './store'

export interface CancelOrderInput {
  customerId: string
  orderId: string
  now: Date
  actor: { type: AuditActorType; id?: string }
  trigger: AuditTrigger
  requestId?: string
}

/**
 * Asks to stop an order, in the caller's transaction. It returns the
 * order, or null when the customer has no order with that id.
 *
 * Nothing is cancelled here. The request is noted on the order and an
 * outbox event asks the broker, which may still fill the order first.
 * Until the broker answers, the customer sees the order as cancelling.
 * That is also why an order that was not sent yet is not cancelled on
 * the spot: an earlier attempt may have reached the broker already,
 * and only the broker can say. The events of an order run in order,
 * so the cancel reaches the broker after the order did.
 *
 * Asking again changes nothing. An order that has ended is refused with
 * ORDER_NOT_OPEN.
 */
export async function requestOrderCancel(
  tx: Tx,
  input: CancelOrderInput
): Promise<Order | null> {
  const order = await lockOrder(tx, input.orderId)
  if (!order || order.customerId !== input.customerId) return null
  if (isOrderFinal(order.state)) {
    throw new OrderRefusedError(
      ORDER_ERROR_CODES.not_open,
      ORDER_REFUSAL_COPY[ORDER_ERROR_CODES.not_open]
    )
  }
  if (order.cancelRequestedAt !== null) return order

  const [updated] = await tx
    .update(orders)
    .set({ cancelRequestedAt: input.now })
    .where(eq(orders.id, order.id))
    .returning()
  await writeAudit(tx, {
    actor: input.actor,
    trigger: input.trigger,
    requestId: input.requestId,
    action: 'orders.order.cancel_requested',
    entity: { type: 'order', id: order.id },
    before: { state: order.state },
  })
  await append(tx, {
    aggregateType: ORDER_AGGREGATE,
    aggregateId: order.id,
    type: ORDER_EVENTS.cancelRequested,
    key: 'cancel',
    payload: { orderId: order.id },
  })
  return updated
}
