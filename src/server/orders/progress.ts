import 'server-only'

import { eq } from 'drizzle-orm'

import type { AuditAction } from '~domain/audit/types'
import type { Journal } from '~domain/ledger/journal'
import {
  buyFilled,
  buyReleased,
  sellFilled,
  sellReleased,
  tradeSettled,
} from '~domain/ledger/templates'
import { fillAmountFor, type PricedFill } from '~domain/orders/fills'
import {
  isOrderFinal,
  ORDER_REASONS,
  orderReasonFromProvider,
  ORDER_STATES_AT_BROKER,
  orderMachine,
  type OrderReason,
  type OrderState,
} from '~domain/orders/order'
import { orderPollDelayMs } from '~domain/orders/polling'
import { ranBefore } from '~domain/outbox/events'
import { writeAudit } from '~server/audit/write'
import { lockCustomerMoney } from '~server/customers/customers'
import { whyItStops } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { fillRecordId } from '~server/db/record-id'
import { orderFills, orders } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { leftByLostRun, post } from '~server/ledger/post'
import type { OutboxEvent } from '~server/outbox/handlers'
import { brokerProvider, type BrokerOrder } from '~server/providers/broker'
import { classifyProviderError } from '~server/providers/errors'
import { providerKey } from '~server/providers/key'
import { recordTransition } from '~server/transitions/record'

import { ORDER_AGGREGATE } from './events'
import { fillsOf, lockOrder, type Order } from './store'

/**
 * The outbox handlers that move an order along, and the one function
 * they share to take in what the broker says.
 *
 * Each handler locks the order row first and returns quietly when the
 * order has already moved past its step, because an event can be
 * delivered again. The drain holds the aggregate's lock around it too,
 * so the events of one order run one at a time and in order.
 */

const SYSTEM = { type: 'system' } as const

const isAtBroker = (state: OrderState) =>
  (ORDER_STATES_AT_BROKER as readonly OrderState[]).includes(state)

const FINAL_AUDIT: Partial<Record<OrderState, AuditAction>> = {
  filled: 'orders.order.filled',
  cancelled: 'orders.order.cancelled',
  rejected: 'orders.order.rejected',
  expired: 'orders.order.expired',
}

/** What the fills of an order did not use, and the journal that gives it back. */
function releaseOf(
  { id: orderId, customerId, symbol, side, lockedAmount, quantity }: Order,
  { filledQuantity = 0n, filledAmount = 0n } = {}
): { released: bigint; journals: Journal[] } {
  const released =
    side === 'buy' ? lockedAmount - filledAmount : quantity - filledQuantity
  if (released <= 0n) return { released, journals: [] }
  return {
    released,
    journals: [
      side === 'buy'
        ? buyReleased({ orderId, customerId, amount: released })
        : sellReleased({ orderId, customerId, symbol, quantity: released }),
    ],
  }
}

/**
 * Ends an order: posts the release of whatever is still locked, writes
 * the final state with its transition and an audit row. After this the
 * order holds nothing in the ledger.
 */
async function finish(
  tx: Tx,
  order: Order,
  end: {
    state: 'filled' | 'cancelled' | 'rejected' | 'expired'
    reason: string | null
    filledQuantity: bigint
    filledAmount: bigint
    detail?: Record<string, unknown>
    /**
     * The journals of the fills that came with the end. They are posted
     * in one call with the release, before it.
     */
    fills?: readonly Journal[]
  }
) {
  orderMachine.assertTransition(order.state, end.state)
  const orderId = order.id
  const { released, journals } = releaseOf(order, end)
  await post(
    tx,
    { type: 'order', id: orderId },
    ...(end.fills ?? []),
    ...journals
  )

  await tx
    .update(orders)
    .set({
      state: end.state,
      filledQuantity: end.filledQuantity,
      filledAmount: end.filledAmount,
      reasonCode: end.reason,
      nextAttemptAt: null,
    })
    .where(eq(orders.id, orderId))
  await recordTransition(tx, {
    aggregateType: ORDER_AGGREGATE,
    aggregateId: orderId,
    from: order.state,
    to: end.state,
    reason: end.reason,
    detail: { ...end.detail, released },
    actor: SYSTEM,
  })
  await writeAudit(tx, {
    actor: SYSTEM,
    trigger: 'system',
    action: FINAL_AUDIT[end.state]!,
    entity: { type: 'order', id: orderId },
    before: { state: order.state },
    after: {
      state: end.state,
      reason: end.reason,
      filledQuantity: end.filledQuantity,
      filledAmount: end.filledAmount,
      released,
    },
  })
}

/**
 * Takes in where the broker says an order stands: posts every fill it
 * has not seen yet, then moves the order to the state that follows.
 *
 * - A fill is a row in order_fills and a journal of its own, with the
 *   row's id as the reference. A fill the broker reports again, in a
 *   later answer or twice in the same one, is recognised by its id and
 *   skipped. The row's id is made from the broker's (fillRecordId), so
 *   a run that starts over gives the fill the same one.
 * - The journals of the new fills, and the release when the order ends,
 *   are posted in one call.
 * - A fill's cents are what the order's fills so far come to, rounded
 *   once, less what the earlier fills moved (fillAmountFor). So a buy
 *   filled in many parts never costs more than its lock, and a fill
 *   can move no cents and only its shares.
 * - A final answer ends the order and releases what is left.
 * - An answer that is not final moves the order to partially_filled
 *   once something has filled, and otherwise leaves it as it is.
 *
 * An answer that breaks the rules, such as more filled than was
 * ordered, a rejection after a fill, or a fill that costs more than
 * was set aside, throws. The event is then retried and ends up dead,
 * where a person sees it, instead of landing in the ledger.
 */
export async function applyBrokerOrder(
  tx: Tx,
  order: Order,
  report: BrokerOrder,
  options: {
    /**
     * The reason for a cancel the customer did not ask for, when the
     * broker gives none of ours: the platform asked for it.
     */
    cancelReason?: OrderReason
  } = {}
): Promise<void> {
  if (!isAtBroker(order.state)) {
    throw new Error(`Order ${order.id} is ${order.state}, not at the broker`)
  }
  const { id: orderId, customerId, symbol, side } = order

  const now = getRouteRuntime().now()
  const earlier = await fillsOf(tx, orderId)
  const known = new Set(earlier.map((fill) => fill.providerFillId))
  // The exact parts so far, which the next fill's cents are worked out from
  const priced: PricedFill[] = earlier.map(({ quantity, price }) => ({
    quantity,
    price,
  }))
  let { filledQuantity, filledAmount } = order
  let newFills = 0
  const journals: Journal[] = []
  for (const fill of report.fills) {
    if (known.has(fill.fillId)) continue
    if (fill.quantity <= 0n || fill.price <= 0n) {
      throw new Error(`The broker reported an empty fill for order ${orderId}`)
    }
    if (filledQuantity + fill.quantity > order.quantity) {
      throw new Error(`The broker filled more than order ${orderId} asked for`)
    }
    priced.push({ quantity: fill.quantity, price: fill.price })
    const amount = fillAmountFor({
      side,
      symbol,
      fills: priced,
      recorded: filledAmount,
    })
    const fillId = fillRecordId(orderId, fill.fillId)
    await tx.insert(orderFills).values({
      id: fillId,
      orderId,
      quantity: fill.quantity,
      price: fill.price,
      amount,
      executedAt: fill.executedAt,
      settlesAt: fill.settlesAt,
      createdAt: now,
      providerFillId: fill.fillId,
    })
    const input = {
      fillId,
      customerId,
      symbol,
      quantity: fill.quantity,
      amount,
    }
    journals.push(side === 'buy' ? buyFilled(input) : sellFilled(input))
    // Booked with the fill, as if the broker paid at once. A real one settles
    // in a batch later, and its adapter posts this when the report arrives.
    // What a sale brought in is held until settlesAt all the same
    if (amount > 0n) {
      journals.push(tradeSettled({ fillId, side, amount }))
    }
    filledQuantity += fill.quantity
    filledAmount += amount
    newFills += 1
    // The same fill twice in one answer is still one fill
    known.add(fill.fillId)
  }
  // The checks on the row refuse this too, but only after the post. A ledger
  // outside this transaction would keep what it posted, out of the lock of
  // another order
  if (
    filledQuantity > order.quantity ||
    (side === 'buy' && filledAmount > order.lockedAmount)
  ) {
    throw new Error(`Order ${orderId} spent more than it set aside`)
  }
  // What a sale brings in cannot leave before it settles. A withdrawal asked
  // for at this moment reads the fills and the balance before it or after it,
  // and never one of each
  if (side === 'sell' && filledAmount > order.filledAmount) {
    await lockCustomerMoney(tx, customerId)
  }

  // The broker's reason as one of ours, its own words kept in the detail
  const fromBroker = (
    fallback: Parameters<typeof orderReasonFromProvider>[1]
  ) => {
    const { code, providerReason } = orderReasonFromProvider(
      report.reason,
      fallback
    )
    return {
      reason: code,
      ...(providerReason === null ? {} : { detail: { providerReason } }),
    }
  }

  switch (report.status) {
    case 'filled':
      if (filledQuantity !== order.quantity) {
        throw new Error(
          `The broker says order ${orderId} filled, and it did not`
        )
      }
      return finish(tx, order, {
        state: 'filled',
        reason: null,
        filledQuantity,
        filledAmount,
        fills: journals,
      })
    case 'cancelled':
      return finish(tx, order, {
        state: 'cancelled',
        ...fromBroker(
          order.cancelRequestedAt
            ? ORDER_REASONS.cancelled_by_customer
            : (options.cancelReason ?? null)
        ),
        filledQuantity,
        filledAmount,
        fills: journals,
      })
    case 'expired':
      return finish(tx, order, {
        state: 'expired',
        reason: ORDER_REASONS.time_expired,
        filledQuantity,
        filledAmount,
        fills: journals,
      })
    case 'rejected':
      // A broker refuses an order whole, before any of it fills. A
      // rejection with fills would leave the customer holding shares
      // of an order that says it never went through
      if (filledQuantity > 0n) {
        throw new Error(
          `The broker rejected order ${orderId} after part of it filled`
        )
      }
      return finish(tx, order, {
        state: 'rejected',
        ...fromBroker(ORDER_REASONS.broker_rejected),
        filledQuantity,
        filledAmount,
      })
    case 'accepted':
    case 'partially_filled': {
      if (newFills === 0) return
      orderMachine.assertTransition(order.state, 'partially_filled')
      await post(tx, { type: 'order', id: orderId }, ...journals)
      await tx
        .update(orders)
        .set({ state: 'partially_filled', filledQuantity, filledAmount })
        .where(eq(orders.id, orderId))
      await recordTransition(tx, {
        aggregateType: ORDER_AGGREGATE,
        aggregateId: orderId,
        from: order.state,
        to: 'partially_filled',
        detail: { filledQuantity },
        actor: SYSTEM,
      })
      // A partial fill moves money, so it has its row like the end does
      await writeAudit(tx, {
        actor: SYSTEM,
        trigger: 'system',
        action: 'orders.order.partially_filled',
        entity: { type: 'order', id: orderId },
        before: {
          state: order.state,
          filledQuantity: order.filledQuantity,
          filledAmount: order.filledAmount,
        },
        after: {
          state: 'partially_filled',
          filledQuantity,
          filledAmount,
          fills: newFills,
        },
      })
    }
  }
}

/**
 * `order.created`: hands the order to the broker.
 *
 * The broker's idempotency key is `order-submit:<orderId>`
 * (providerKey): the order and the step, never the event. A run that
 * called the broker and then crashed, retried or requeued under any
 * event, gets the same order back instead of placing a second one.
 * A failure worth another try is thrown for the outbox to retry. A
 * final refusal rejects the order and gives everything back. When a run
 * that was lost has given it back, the order ends without the broker
 * (leftByLostRun).
 *
 * Nothing goes to the broker for an account that is frozen, or was since
 * the customer placed the order: it ends here, and gives everything back.
 * When an earlier try may have placed it, only the broker can say. It is
 * asked, and an order it has goes on to `submitted`, where the event of the
 * freeze cancels it (endPausedOrder).
 */
export async function submitOrder(tx: Tx, event: OutboxEvent): Promise<void> {
  const order = await lockOrder(tx, event.aggregateId)
  if (!order || order.state !== 'created') return
  orderMachine.assertTransition(order.state, 'submitted')
  const about = { type: 'order', id: order.id } as const
  if (
    ranBefore(event) &&
    (await leftByLostRun(tx, about, ...releaseOf(order).journals)).length > 0
  ) {
    // The broker refused it then, so it is not asked for the order again
    return finish(tx, order, {
      state: 'rejected',
      reason: ORDER_REASONS.broker_rejected,
      filledQuantity: 0n,
      filledAmount: 0n,
    })
  }
  const now = getRouteRuntime().now()
  const broker = brokerProvider.get()
  const key = providerKey('order-submit', order.id)

  let ref: string
  if ((await whyItStops(tx, order)) !== null) {
    // Every failure of the question is thrown: the money is given back only
    // once the broker has said that it has no such order
    const placed = ranBefore(event) ? await broker.findOrder(key, now) : null
    if (!placed) {
      return finish(tx, order, {
        state: 'rejected',
        reason: ORDER_REASONS.account_paused,
        filledQuantity: 0n,
        filledAmount: 0n,
      })
    }
    ref = placed.ref
  } else {
    try {
      ;({ ref } = await broker.placeOrder({
        key,
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        type: order.type,
        quantity: order.quantity,
        worstPrice: order.worstPrice,
        expiresAt: order.expiresAt,
        now,
      }))
    } catch (error) {
      const failure = classifyProviderError(error)
      if (failure.retryable) throw error
      const { code, providerReason } = orderReasonFromProvider(
        failure.code,
        ORDER_REASONS.broker_rejected
      )
      return finish(tx, order, {
        state: 'rejected',
        reason: code,
        filledQuantity: 0n,
        filledAmount: 0n,
        detail: {
          message: failure.message,
          ...(providerReason === null ? {} : { providerReason }),
        },
      })
    }
  }

  // Moves nothing, and is posted all the same: a run that was lost may have
  // been refused, and be on its way to give everything back
  await post(tx, about)
  await tx
    .update(orders)
    .set({
      state: 'submitted',
      providerRef: ref,
      attempt: 0,
      nextAttemptAt: new Date(now.getTime() + orderPollDelayMs(1)),
    })
    .where(eq(orders.id, order.id))
  await recordTransition(tx, {
    aggregateType: ORDER_AGGREGATE,
    aggregateId: order.id,
    from: 'created',
    to: 'submitted',
    detail: { providerRef: ref },
    actor: SYSTEM,
  })
  await writeAudit(tx, {
    actor: SYSTEM,
    trigger: 'system',
    action: 'orders.order.submitted',
    entity: { type: 'order', id: order.id },
    before: { state: 'created' },
    after: { state: 'submitted', providerRef: ref },
  })
}

/**
 * `order.poll`: asks the broker where the order stands, and takes the
 * answer in. The sweeper appends one per attempt.
 *
 * Every failure is thrown, the final ones too. The broker holds the
 * order and may fill it, so this side never drops it by itself: a poll
 * that keeps failing ends up dead, where a person sees it. What this
 * side may do is ask the broker to stop a market order at the end of
 * its time (endMarketOrder).
 */
export async function pollOrder(tx: Tx, event: OutboxEvent): Promise<void> {
  const order = await lockOrder(tx, event.aggregateId)
  if (!order || !isAtBroker(order.state) || !order.providerRef) return
  const report = await brokerProvider
    .get()
    .getOrder(order.providerRef, getRouteRuntime().now())
  await applyBrokerOrder(tx, order, report)
}

/**
 * Asks the broker to cancel an order it holds, and answers with what
 * the broker says, without taking it in. The call to the broker alone,
 * so a caller can tell a failure of the broker from one of its own.
 *
 * The key is `order-cancel:<orderId>` (providerKey), whoever asks: the
 * customer's cancel, the end of a market order's time, a freeze of the
 * account, or a person in ops once polling has stopped. The broker takes
 * one cancel per order,
 * however many ask and however often, and may answer a repeat with
 * what it answered the first time.
 */
export async function askBrokerToCancel(order: Order): Promise<BrokerOrder> {
  if (!order.providerRef || !isAtBroker(order.state)) {
    throw new Error(`Order ${order.id} is not at the broker yet`)
  }
  return brokerProvider.get().cancelOrder({
    ref: order.providerRef,
    key: providerKey('order-cancel', order.id),
    now: getRouteRuntime().now(),
  })
}

/**
 * Asks the broker to cancel an order it holds (askBrokerToCancel), and
 * takes in its answer (applyBrokerOrder). Pass the order locked.
 *
 * A fill that came first stands: the order may end filled, or cancelled
 * with a part filled. An answer that still says the order is open ends
 * nothing.
 *
 * `cancelReason` is the reason for a cancel the customer did not ask
 * for, when the broker gives none of ours.
 */
export async function cancelAtBroker(
  tx: Tx,
  order: Order,
  options: { cancelReason?: OrderReason } = {}
): Promise<void> {
  const report = await askBrokerToCancel(order)
  await applyBrokerOrder(tx, order, report, options)
}

/**
 * `order.cancel_requested`: asks the broker to stop the order, and
 * takes in its answer. A fill can come first, and then stands: the
 * order may end filled, or cancelled with a part filled.
 *
 * The events of an order run in order, so this one comes after the
 * order was submitted. Every failure is thrown, as for a poll. The key
 * is `order-cancel:<orderId>`, the same for any event that runs it and
 * for the end of a market order's time: an order is cancelled once.
 */
export async function cancelOrderAtBroker(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const order = await lockOrder(tx, event.aggregateId)
  if (!order || order.cancelRequestedAt === null || isOrderFinal(order.state)) {
    return
  }
  await cancelAtBroker(tx, order)
}

/**
 * `order.time_ended`: a market order is still open at the end of its
 * time (MARKET_ORDER_LIFETIME_MS), because the broker filled only part
 * of it or none yet. The sweeper appends it. It asks the broker to
 * cancel the rest and takes in the answer, as a customer's cancel
 * does: a fill that came first stands, and the rest of the lock comes
 * back. Every failure is thrown, as for a poll. The key is the cancel's,
 * `order-cancel:<orderId>`.
 */
export async function endMarketOrder(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const order = await lockOrder(tx, event.aggregateId)
  if (!order || !isAtBroker(order.state) || !order.providerRef) return
  await cancelAtBroker(tx, order, {
    cancelReason: ORDER_REASONS.market_time_ended,
  })
}

/**
 * `order.account_paused`: staff froze the account while the order was open.
 * The freeze appends one for each open order. It asks the broker to cancel
 * and takes in the answer, as a customer's cancel does: a fill that came
 * first stands, and the rest of the lock comes back. Every failure is
 * thrown, as for a poll. The key is the cancel's, `order-cancel:<orderId>`.
 *
 * It does not ask whether the account is still frozen. The order was on its
 * way at the freeze, and it ends also when the account has gone on since.
 * One that had not reached the broker has ended by now: the events of an
 * order run in order, and its first one saw to it (submitOrder).
 */
export async function endPausedOrder(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const order = await lockOrder(tx, event.aggregateId)
  if (!order || !isAtBroker(order.state) || !order.providerRef) return
  await cancelAtBroker(tx, order, {
    cancelReason: ORDER_REASONS.account_paused,
  })
}
