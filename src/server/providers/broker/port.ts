import 'server-only'

import type { InstrumentSymbol } from '~domain/money/assets'
import type { OrderSide, OrderType } from '~domain/orders/order'

/**
 * Placing orders for shares. The port is what the product needs from a
 * broker, in the product's words: place an order, ask where it stands,
 * and cancel it.
 *
 * Quantities are share units and prices are at the instrument's price
 * scale, as bigints, like everywhere else. An adapter turns them into
 * whatever its vendor wants.
 *
 * `now` is the reading of the clock to answer for. The caller passes
 * it in, so a test moves time by moving its clock.
 */

/** Where an order stands at the broker. */
export const BROKER_ORDER_STATUSES = [
  /** Taken, and nothing has filled yet. */
  'accepted',
  /** Part has filled. The rest is still working. */
  'partially_filled',
  /** All of it has filled. */
  'filled',
  /** Stopped on request. Fills before that stand. */
  'cancelled',
  /** Refused. Nothing filled. */
  'rejected',
  /** Its time ran out. Fills before that stand. */
  'expired',
] as const
export type BrokerOrderStatus = (typeof BROKER_ORDER_STATUSES)[number]

/** One execution of part or all of an order. */
export interface BrokerFill {
  /** The broker's id for the fill. Unique within its order, and stable. */
  fillId: string
  /** Share units. */
  quantity: bigint
  /** Price of one whole share, at the price scale. */
  price: bigint
  executedAt: Date
  /**
   * When the broker pays for a sale, or is paid for a buy. In the US that is
   * the first business day after the trade at the latest, unless both sides
   * agreed on another (17 CFR 240.15c6-1). What a sale brought in does not
   * leave the platform before (docs/limits.md).
   */
  settlesAt: Date
}

export interface BrokerOrder {
  /** The broker's reference for the order. */
  ref: string
  status: BrokerOrderStatus
  /** Every fill so far, oldest first. The list only grows. */
  fills: BrokerFill[]
  /**
   * Why, as a reason code, when the order was rejected or cancelled.
   * Null otherwise. A real broker may send its own words instead: the
   * flow keeps only its own codes and puts anything else in the
   * transition's detail as `providerReason` (orderReasonFromProvider).
   */
  reason: string | null
}

export interface PlaceBrokerOrderInput {
  /**
   * The idempotency key. A second call under the same key places
   * nothing and answers with the first order.
   */
  key: string
  /** The product's own id for the order. */
  orderId: string
  symbol: InstrumentSymbol
  side: OrderSide
  type: OrderType
  /** Share units. */
  quantity: bigint
  /**
   * The worst price the order may fill at. For a limit order it is the
   * limit. For a market order it is the edge of the buffer: the broker
   * must not fill past it, and refuses the order if the price has left
   * it. So no fill ever costs more than the product set aside.
   */
  worstPrice: bigint
  /** When an unfilled rest stops working. Null for no end. */
  expiresAt: Date | null
  now: Date
}

export interface CancelBrokerOrderInput {
  ref: string
  /** The idempotency key of the cancel. */
  key: string
  now: Date
}

export interface BrokerPort {
  /** Hands an order to the broker. It answers with its reference. */
  placeOrder(input: PlaceBrokerOrderInput): Promise<{ ref: string }>
  /** Where an order stands, with all its fills. */
  getOrder(ref: string, now: Date): Promise<BrokerOrder>
  /**
   * The order that was placed under this key, or null when there is none
   * and a call that is still on its way will make none. It places nothing.
   *
   * The app asks it when it must not place an order any more, and an
   * earlier call may have got through without an answer. A null gives the
   * customer's money back, so an adapter that cannot be sure throws a
   * retryable error instead.
   */
  findOrder(key: string, now: Date): Promise<BrokerOrder | null>
  /**
   * Asks the broker to stop an order. It answers with where the order
   * stands after that: cancelled, or already in a final state, in
   * which case nothing changes. Fills that came first stand.
   */
  cancelOrder(input: CancelBrokerOrderInput): Promise<BrokerOrder>
}

export function isBrokerOrderFinal(status: BrokerOrderStatus): boolean {
  return (
    status === 'filled' ||
    status === 'cancelled' ||
    status === 'rejected' ||
    status === 'expired'
  )
}
