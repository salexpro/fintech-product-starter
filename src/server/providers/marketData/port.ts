import 'server-only'

import type { Moments } from '~domain/market/history'
import type { PricePoint, Quote } from '~domain/market/quote'
import type { InstrumentSymbol } from '~domain/money/assets'

/**
 * Prices for the instruments the product trades. The port asks two
 * things: what does this instrument cost at this moment, and what did
 * it cost before.
 *
 * `now` is the reading of the clock to answer for. The caller passes
 * it in, so a test moves time by moving its clock.
 *
 * Unlike the other ports, this one is read from a route handler: a
 * price is a read with no side effect, and an order cannot be sized
 * without one. An adapter that cannot answer throws ProviderError, and
 * the route answers that there is no price right now.
 */
export interface MarketDataPort {
  /** The price of one instrument. */
  quoteOf(symbol: InstrumentSymbol, now: Date): Promise<Quote>
  /** The prices of several, in the order asked for. */
  quotesOf(symbols: readonly InstrumentSymbol[], now: Date): Promise<Quote[]>
  /**
   * What one instrument cost over time: a price for each of the
   * `points` moments spread evenly from `from` to `to`, both included,
   * oldest first (momentsOf). A price here and a quote for the same
   * moment are the same price, or a chart would not end where the price
   * beside it stands. An adapter whose vendor has no price for a moment,
   * such as a night, gives the last one before it.
   */
  historyOf(symbol: InstrumentSymbol, over: Moments): Promise<PricePoint[]>
}
