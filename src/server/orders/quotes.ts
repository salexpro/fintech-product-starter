import 'server-only'

import {
  chartMoments,
  type ChartRange,
  type Moments,
} from '~domain/market/history'
import {
  MARKET_ERROR_CODES,
  type PricePoint,
  type Quote,
} from '~domain/market/quote'
import {
  getAsset,
  INSTRUMENTS,
  PRICE_SCALE,
  type InstrumentSymbol,
} from '~domain/money/assets'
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

/** The instruments with their quotes, as the API sends them. */
export function instrumentViews(quotes: readonly Quote[]) {
  return quotes.map((quote) => {
    const { symbol } = quote
    const { name, baseAsset, quoteAsset, priceScale } = INSTRUMENTS[symbol]
    return {
      symbol,
      name,
      baseAsset,
      quoteAsset,
      priceScale,
      quantityScale: getAsset(baseAsset).scale,
      quote: quoteView(quote),
    }
  })
}

/** A chart of prices as the API sends it. */
export function priceChartView(
  symbol: InstrumentSymbol,
  range: ChartRange,
  points: readonly PricePoint[]
) {
  return {
    symbol,
    range,
    points: points.map(({ at, price }) => ({
      at: at.toISOString(),
      price: formatDecimal(price, PRICE_SCALE),
    })),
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

/** What an instrument cost at each of these moments. Fails as a quote does. */
export async function pricesOver(
  symbol: InstrumentSymbol,
  over: Moments
): Promise<PricePoint[]> {
  try {
    return await marketDataProvider.get().historyOf(symbol, over)
  } catch (error) {
    throw unavailable(error)
  }
}

/**
 * The chart of one instrument: its prices over the range, and last the
 * price of `now`. That one is the quote itself, so the line ends at the
 * price that stands beside it.
 */
export async function priceChart(
  symbol: InstrumentSymbol,
  range: ChartRange,
  now: Date
): Promise<PricePoint[]> {
  // Without a beginning there is always a whole step in a range
  const moments = chartMoments(range, now)!
  const [past, quote] = await Promise.all([
    pricesOver(symbol, moments),
    quoteAt(symbol, now),
  ])
  return [
    ...past.filter(({ at }) => at < quote.asOf),
    { at: quote.asOf, price: quote.price },
  ]
}
