import 'server-only'

import type { DehydratedState } from '@tanstack/react-query'

import type { ChartRange } from '~domain/market/history'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import type { Db } from '~server/db/client'
import {
  instrumentViews,
  priceChart,
  priceChartView,
  quotesAt,
} from '~server/orders'

import { ordersSeed, portfolioSeed } from './customer-seeds'
import { seededState, seedOf } from './seed'

const SYMBOLS = Object.keys(INSTRUMENTS) as InstrumentSymbol[]

/** The prices of one share over a range. */
export const priceHistorySeed = (
  symbol: InstrumentSymbol,
  range: ChartRange,
  now: Date
) =>
  seedOf(
    '/api/v1/instruments/{symbol}/history',
    { params: { path: { symbol }, query: { range } } },
    async () =>
      priceChartView(symbol, range, await priceChart(symbol, range, now))
  )

/** What the trade page shows first: prices, the line of each share, orders. */
export function tradeState(
  db: Db,
  customerId: string,
  { range, latest, now }: { range: ChartRange; latest: number; now: Date }
): Promise<DehydratedState> {
  return seededState([
    portfolioSeed(db, customerId, now),
    ordersSeed(db, customerId, { limit: latest }),
    seedOf('/api/v1/instruments', {}, async () => ({
      instruments: instrumentViews(await quotesAt(SYMBOLS, now)),
    })),
    ...SYMBOLS.map((symbol) => priceHistorySeed(symbol, range, now)),
  ])
}
