import 'server-only'

import type { DehydratedState } from '@tanstack/react-query'

import type { ChartRange } from '~domain/market/history'
import type { InstrumentSymbol } from '~domain/money/assets'
import type { Db } from '~server/db/client'
import { quoteAt, quoteView } from '~server/orders'

import { ordersSeed, portfolioSeed } from './customer-seeds'
import { seededState, seedOf } from './seed'
import { priceHistorySeed } from './trade'

/**
 * What the page of one share shows first: its price and its chart, what
 * the customer holds of it, and their open orders for it.
 */
export function shareState(
  db: Db,
  customerId: string,
  {
    symbol,
    range,
    openOrders,
    now,
  }: {
    symbol: InstrumentSymbol
    range: ChartRange
    openOrders: number
    now: Date
  }
): Promise<DehydratedState> {
  return seededState([
    seedOf(
      '/api/v1/instruments/{symbol}/quote',
      { params: { path: { symbol } } },
      async () => quoteView(await quoteAt(symbol, now))
    ),
    priceHistorySeed(symbol, range, now),
    portfolioSeed(db, customerId, now),
    ordersSeed(db, customerId, { group: 'open', symbol, limit: openOrders }),
  ])
}
