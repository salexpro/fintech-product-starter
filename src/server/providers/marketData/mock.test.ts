import { describe, expect, it } from 'vitest'

import { simulatedPriceAt } from '~domain/market/walk'
import type { InstrumentSymbol } from '~domain/money/assets'

import { ProviderError } from '../errors'
import { createMockMarketData } from './mock'

const marketData = createMockMarketData()
const now = new Date('2026-03-01T10:00:07.250Z')

describe('the mock market data', () => {
  it('quotes the simulated price, for the bucket the moment falls in', async () => {
    expect(await marketData.quoteOf('NOVA', now)).toEqual({
      symbol: 'NOVA',
      price: simulatedPriceAt('NOVA', now),
      asOf: new Date('2026-03-01T10:00:05.000Z'),
      validUntil: new Date('2026-03-01T10:00:10.000Z'),
    })
  })

  it('quotes several in the order asked for', async () => {
    const quotes = await marketData.quotesOf(['ORBT', 'ACME'], now)
    expect(quotes.map((quote) => quote.symbol)).toEqual(['ORBT', 'ACME'])
    expect(quotes[1].price).toBe(simulatedPriceAt('ACME', now))
  })

  it('refuses a symbol it does not trade, for good', async () => {
    const error = await marketData
      .quoteOf('USD' as InstrumentSymbol, now)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'PROVIDER_INVALID_REQUEST',
      retryable: false,
    })
  })
})
