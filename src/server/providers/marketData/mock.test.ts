import { describe, expect, it } from 'vitest'

import { CHART_RANGES, chartMoments } from '~domain/market/history'
import { simulatedPriceAt } from '~domain/market/walk'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { mockBrokerOrderAt } from '~server/providers/broker/mock'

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

  it('gives a history of as many prices as asked for, from one end to the other', async () => {
    const history = await marketData.historyOf('ORBT', {
      from: new Date('2026-03-01T06:00:00.000Z'),
      to: new Date('2026-03-01T10:00:00.000Z'),
      points: 5,
    })
    expect(history.map(({ at }) => at.toISOString())).toEqual([
      '2026-03-01T06:00:00.000Z',
      '2026-03-01T07:00:00.000Z',
      '2026-03-01T08:00:00.000Z',
      '2026-03-01T09:00:00.000Z',
      '2026-03-01T10:00:00.000Z',
    ])
  })

  it.each(Object.keys(INSTRUMENTS) as InstrumentSymbol[])(
    'gives %s the price in a history that a quote gives it at the same moment',
    async (symbol) => {
      for (const range of CHART_RANGES) {
        const history = await marketData.historyOf(
          symbol,
          chartMoments(range, now)!
        )
        for (const { at, price } of history) {
          const quote = await marketData.quoteOf(symbol, at)
          expect(quote.price).toBe(price)
        }
      }
    }
  )

  it('shows an order the broker filled at the price the chart has then', async () => {
    // Placed on the hour, and filled at once: the moment is on the chart
    const placedAt = new Date('2026-02-28T15:00:00.000Z')
    const { fills } = mockBrokerOrderAt(
      'mock_ord_1',
      {
        orderId: 'order_1',
        symbol: 'ACME',
        side: 'buy',
        type: 'market',
        quantity: '2.000000',
        worstPrice: '1000.0000',
        submittedAt: placedAt.toISOString(),
        expiresAt: null,
        cancelledAt: null,
      },
      now,
      0
    )
    const week = await marketData.historyOf('ACME', chartMoments('1W', now)!)
    const then = week.find(({ at }) => at.getTime() === placedAt.getTime())
    expect(fills).toHaveLength(1)
    expect(then?.price).toBe(fills[0].price)
  })

  it('refuses a symbol it does not trade, for good', async () => {
    const symbol = 'USD' as InstrumentSymbol
    for (const ask of [
      () => marketData.quoteOf(symbol, now),
      () => marketData.historyOf(symbol, chartMoments('1D', now)!),
    ]) {
      const error = await ask().catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({
        code: 'PROVIDER_INVALID_REQUEST',
        retryable: false,
      })
    }
  })
})
