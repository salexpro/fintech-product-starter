import 'server-only'

import { ASSETS, PRICE_SCALE, SHARE_SCALE } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import {
  isOrderFinal,
  orderDisplayState,
  orderGroupOf,
  orderReasonCopy,
} from '~domain/orders/order'
import { describeOrderMove } from '~domain/orders/timeline'
import type { TimelineEntry } from '~domain/shared/timeline'
import type { StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import type { Order, OrderFill } from './store'

const USD_SCALE = ASSETS.USD.scale

const shares = (units: bigint) => formatDecimal(units, SHARE_SCALE)
const price = (units: bigint) => formatDecimal(units, PRICE_SCALE)
const dollars = (units: bigint) => formatDecimal(units, USD_SCALE)

/** An order as the API sends it: decimal strings, and the state for people. */
export function orderView(order: Order) {
  const cancelRequested = order.cancelRequestedAt !== null
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    quantity: shares(order.quantity),
    filledQuantity: shares(order.filledQuantity),
    limitPrice: order.limitPrice === null ? null : price(order.limitPrice),
    quotePrice: price(order.quotePrice),
    worstPrice: price(order.worstPrice),
    lockedAmount: dollars(order.lockedAmount),
    filledAmount: dollars(order.filledAmount),
    state: order.state,
    displayState: orderDisplayState({ state: order.state, cancelRequested }),
    group: orderGroupOf(order.state),
    reasonCode: order.reasonCode,
    reason: orderReasonCopy(order.reasonCode, {
      filled: order.filledQuantity > 0n,
    }),
    cancelRequested,
    expiresAt: order.expiresAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    version: order.version,
  }
}

export function fillView(fill: OrderFill) {
  return {
    id: fill.id,
    quantity: shares(fill.quantity),
    price: price(fill.price),
    amount: dollars(fill.amount),
    executedAt: fill.executedAt.toISOString(),
  }
}

/**
 * The moves of an order, in words for the customer. A step that was
 * under way and has been passed since is shown as done: only the
 * latest step can still be under way.
 */
export function orderTimeline(
  order: Pick<Order, 'side' | 'type' | 'state'>,
  transitions: readonly StateTransition[]
): TimelineEntry[] {
  const entries = toTimeline(transitions, (transition) =>
    describeOrderMove(
      { toState: transition.toState, reason: transition.reason },
      { side: order.side, type: order.type, ended: isOrderFinal(order.state) }
    )
  )
  return entries.map((entry, index) =>
    entry.tone === 'current' && index < entries.length - 1
      ? { ...entry, tone: 'done' as const }
      : entry
  )
}
