import 'server-only'

import { MARKET_ERROR_CODES, type Quote } from '~domain/market/quote'
import { PRICE_SCALE, type InstrumentSymbol } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { marketDataProvider } from '~server/providers/marketData'

import { OrderRefusedError, ORDER_REFUSAL_COPY } from './errors'

/** A quote as the API sends it. */
export function quoteView(quote: Quote) {
  return {
    symbol: quote.symbol,
    price: formatDecimal(quote.price, PRICE_SCALE),
    asOf: quote.asOf.toISOString(),
    validUntil: quote.validUntil.toISOString(),
  }
}

const unavailable = (cause: unknown) =>
  new OrderRefusedError(
    MARKET_ERROR_CODES.price_unavailable,
    ORDER_REFUSAL_COPY[MARKET_ERROR_CODES.price_unavailable],
    { cause }
  )

/**
 * The prices of the instruments at `now`, from the market data
 * provider. A provider that fails is a refusal with PRICE_UNAVAILABLE.
 */
export async function quotesAt(
  symbols: readonly InstrumentSymbol[],
  now: Date
): Promise<Quote[]> {
  try {
    return await marketDataProvider.get().quotesOf(symbols, now)
  } catch (error) {
    throw unavailable(error)
  }
}

export async function quoteAt(
  symbol: InstrumentSymbol,
  now: Date
): Promise<Quote> {
  try {
    return await marketDataProvider.get().quoteOf(symbol, now)
  } catch (error) {
    throw unavailable(error)
  }
}
