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

/** What an instrument cost at a moment. A history is a list of these. */
export interface PricePoint {
  at: Date
  /** The price of one whole share, at the instrument's price scale. */
  price: bigint
}

/** The codes the API answers with when it cannot say a price. */
export const MARKET_ERROR_CODES = {
  /** The market data provider did not answer. Try again shortly. */
  price_unavailable: 'PRICE_UNAVAILABLE',
} as const
export type MarketErrorCode =
  (typeof MARKET_ERROR_CODES)[keyof typeof MARKET_ERROR_CODES]
