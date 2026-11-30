import 'server-only'

import type { Quote } from '~domain/market/quote'
import {
  isInstrumentSymbol,
  PRICE_BUCKET_MS,
  priceBucketOf,
  priceBucketStart,
  simulatedPrice,
} from '~domain/market/walk'
import type { InstrumentSymbol } from '~domain/money/assets'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import type { MarketDataPort } from './port'

/**
 * Market data from the simulated walk in src/domain/market/walk.ts. It
 * keeps no state: the price is worked out from the symbol and the time
 * it is asked for, so every instance of the app gives the same price
 * at the same moment.
 */
export function createMockMarketData(): MarketDataPort {
  const quoteOf = (symbol: InstrumentSymbol, now: Date): Quote => {
    if (!isInstrumentSymbol(symbol)) {
      throw new ProviderError({
        code: PROVIDER_ERROR_CODES.invalid_request,
        retryable: false,
        provider: 'marketData',
        message: `There is no instrument ${String(symbol)}`,
      })
    }
    const bucket = priceBucketOf(now)
    const asOf = priceBucketStart(bucket)
    return {
      symbol,
      price: simulatedPrice(symbol, bucket),
      asOf,
      // The price holds until the next bucket begins
      validUntil: new Date(asOf.getTime() + PRICE_BUCKET_MS),
    }
  }

  return {
    quoteOf: async (symbol, now) => quoteOf(symbol, now),
    quotesOf: async (symbols, now) =>
      symbols.map((symbol) => quoteOf(symbol, now)),
  }
}
