import { getAsset, getInstrument, type InstrumentSymbol } from '../money/assets'
import { rescale } from '../money/decimal'
import { TRADE_ROUNDING } from '../money/notional'
import type { OrderSide } from './order'

/**
 * The cents each fill of an order moves.
 *
 * An order can fill in many parts, each at its own price. Rounding each
 * part on its own would round many times, while the lock of a buy is
 * rounded once for the whole order: a buy filled in n parts could then
 * cost up to n - 1 cents more than it set aside, and the ledger would
 * refuse its last fill.
 *
 * So the rounding rule applies to the running total of the order, not
 * to each fill. The exact value of every fill so far, quantity times
 * price with nothing dropped, is added up and rounded once by the rule
 * of the side: up for a buy, down for a sell. A fill moves what that
 * rounded total grew by since the fill before it. The fills of an order
 * then add up to its total rounded once, whatever the parts.
 *
 * - A buy never costs more than its lock. Every price is at most the
 *   worst price, so the exact total is at most the quantity at the
 *   worst price, and the lock is that rounded up.
 * - A sell pays its total rounded down once: less than a cent short,
 *   however many parts.
 * - A fill can move no cents at all: a part of a buy that an earlier
 *   round-up already paid for, or a part of a sell worth less than a
 *   cent. Its shares still move.
 */

export interface PricedFill {
  /** Share units. */
  quantity: bigint
  /** Price of one whole share, at the instrument's price scale. */
  price: bigint
}

/** What these fills cost (buy) or pay (sell) together, rounded once. */
export function fillsNotional(
  side: OrderSide,
  symbol: InstrumentSymbol,
  fills: readonly PricedFill[]
): bigint {
  const instrument = getInstrument(symbol)
  const exact = fills.reduce(
    (total, fill) => total + fill.quantity * fill.price,
    0n
  )
  return rescale(
    exact,
    getAsset(instrument.baseAsset).scale + instrument.priceScale,
    getAsset(instrument.quoteAsset).scale,
    TRADE_ROUNDING[side]
  )
}

export interface FillAmountInput {
  side: OrderSide
  symbol: InstrumentSymbol
  /** Every fill of the order so far, the new one included. */
  fills: readonly PricedFill[]
  /** The cents the fills before the new one moved, together. */
  recorded: bigint
}

/**
 * The cents the new fill moves: the fills so far rounded once, less
 * what the earlier ones moved. Zero or more.
 *
 * It throws when the earlier fills moved more than the total comes to,
 * which the rule never does: something else recorded them.
 */
export function fillAmountFor(input: FillAmountInput): bigint {
  const amount =
    fillsNotional(input.side, input.symbol, input.fills) - input.recorded
  if (amount < 0n) {
    throw new RangeError('The earlier fills moved more than the fills come to')
  }
  return amount
}
