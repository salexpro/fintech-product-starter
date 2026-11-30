import type { InstrumentSymbol } from '../money/assets'

/**
 * What an instrument costs right now, as the market data provider says
 * it. One price: the demo has no spread between buying and selling.
 */
export interface Quote {
  symbol: InstrumentSymbol
  /** The price of one whole share, at the instrument's price scale. */
  price: bigint
  /** The moment the price is for. */
  asOf: Date
  /** When to ask again: the price may have changed by then. */
  validUntil: Date
}
