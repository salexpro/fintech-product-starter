import 'server-only'

import type { Quote } from '~domain/market/quote'
import type { InstrumentSymbol } from '~domain/money/assets'

/**
 * Prices for the instruments the product trades. The port asks one
 * thing: what does this instrument cost at this moment.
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
}
