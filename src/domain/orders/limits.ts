import {
  ASSETS,
  getInstrument,
  PRICE_SCALE,
  type InstrumentSymbol,
} from '../money/assets'
import { divide, rescale } from '../money/decimal'
import { formatMoney } from '../money/format'
import { notional } from '../money/notional'
import type { OrderSide, OrderType } from './order'

/**
 * The fixed rules for the size and the price of an order. They are
 * constants on purpose: a limit that depends on the customer or on the
 * day belongs in a risk engine, which this starter does not have.
 *
 * Quantities are share units (six decimals) and prices are at the
 * price scale (four decimals), as everywhere else.
 */

/** The smallest order: one hundredth of a share. */
export const MIN_ORDER_QUANTITY = 10_000n

/** The largest order: one thousand shares. */
export const MAX_ORDER_QUANTITY = 1_000_000_000n

/** The highest limit price the product takes: one million dollars a share. */
export const MAX_LIMIT_PRICE = 10_000_000_000n

/** The highest limit price as people read it: $1,000,000. */
export const MAX_LIMIT_PRICE_TEXT = formatMoney(
  rescale(MAX_LIMIT_PRICE, PRICE_SCALE, ASSETS.USD.scale, 'down'),
  'USD',
  { minDecimals: 0 }
)

export type OrderSizeCheck = 'ok' | 'below_minimum' | 'above_maximum'

/** Where a quantity stands against the size limits. */
export function checkOrderSize(quantity: bigint): OrderSizeCheck {
  if (quantity < MIN_ORDER_QUANTITY) return 'below_minimum'
  if (quantity > MAX_ORDER_QUANTITY) return 'above_maximum'
  return 'ok'
}

/** Whether a limit price is one the product takes. */
export function isLimitPriceInRange(price: bigint): boolean {
  return price > 0n && price <= MAX_LIMIT_PRICE
}

/**
 * How far the price may move against a market order before it fills,
 * in basis points of the quoted price: two percent.
 *
 * A market order has no price when it is placed. It is sent to the
 * broker with the worst price it may fill at, the quote plus the buffer
 * for a buy and minus it for a sell. A buy locks what it would cost at
 * that price, so a fill can never cost more than was set aside, and
 * what is left comes back when the order is done.
 */
export const MARKET_BUFFER_BPS = 200n

const BPS = 10_000n

/** How long a limit order stays open before it expires: one day. */
export const LIMIT_ORDER_LIFETIME_MS = 24 * 60 * 60 * 1000

/**
 * How long a market order may stay open: fifteen minutes. A market
 * order is meant to fill at once. One that is still open after this,
 * because the broker filled only part of it, is cancelled at the
 * broker: what filled stands, and the rest of the lock comes back.
 */
export const MARKET_ORDER_LIFETIME_MS = 15 * 60 * 1000

/**
 * How long after it was placed an order is asked about, at most: two
 * days, a day past the end of the longest order. The broker should
 * have said something final long before. An order still open then is
 * no longer polled: it is left for a person, and the sweeper counts it
 * under `stuck` on every run until someone ends it.
 */
export const ORDER_POLLING_MAX_AGE_MS = 2 * LIMIT_ORDER_LIFETIME_MS

/**
 * When an order stops working: its expiry for a limit order, and
 * MARKET_ORDER_LIFETIME_MS after it was placed for a market order.
 */
export function orderEndsAt(order: {
  type: OrderType
  createdAt: Date
  expiresAt: Date | null
}): Date {
  if (order.type === 'market') {
    return new Date(order.createdAt.getTime() + MARKET_ORDER_LIFETIME_MS)
  }
  if (order.expiresAt === null) {
    throw new RangeError('A limit order has an expiry')
  }
  return order.expiresAt
}

export interface WorstPriceInput {
  side: OrderSide
  type: OrderType
  /** The quote when the order is placed, at the price scale. */
  quotePrice: bigint
  /** The customer's price. For a limit order only. */
  limitPrice: bigint | null
}

/**
 * The worst price an order may fill at. For a limit order that is its
 * limit. For a market order it is the quote moved against the customer
 * by the buffer, rounded away from the quote.
 */
export function worstPriceFor(input: WorstPriceInput): bigint {
  const { side, type, quotePrice, limitPrice } = input
  if (type === 'limit') {
    if (limitPrice === null) {
      throw new RangeError('A limit order needs a limit price')
    }
    return limitPrice
  }
  if (quotePrice <= 0n) throw new RangeError('A quote is more than zero')
  const buffer = divide(quotePrice * MARKET_BUFFER_BPS, BPS, 'up')
  if (side === 'buy') return quotePrice + buffer
  const floor = quotePrice - buffer
  // A price is never zero, however small the quote
  return floor > 0n ? floor : 1n
}

export interface OrderAmountInput {
  symbol: InstrumentSymbol
  /** Share units. */
  quantity: bigint
  /** Price of one whole share, at the price scale. */
  price: bigint
}

/**
 * The cents a buy order sets aside: what it costs at its worst price,
 * rounded up as every buy is. No fill can cost more.
 */
export function buyLockFor(input: OrderAmountInput): bigint {
  return notional({
    instrument: getInstrument(input.symbol),
    side: 'buy',
    quantity: input.quantity,
    price: input.price,
  })
}

/**
 * What an order would cost (buy) or pay (sell) at a price, in cents,
 * with the rounding rule of its side. For an estimate on screen, and
 * for the amount of a fill.
 */
export function orderNotional(
  side: OrderSide,
  input: OrderAmountInput
): bigint {
  return notional({
    instrument: getInstrument(input.symbol),
    side,
    quantity: input.quantity,
    price: input.price,
  })
}
