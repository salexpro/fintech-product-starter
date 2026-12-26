import 'server-only'

import type { DehydratedState } from '@tanstack/react-query'

import type { ChartRange } from '~domain/market/history'
import type { Db } from '~server/db/client'
import { portfolioHistoryOf, portfolioHistoryView } from '~server/portfolio'

import {
  conversionsSeed,
  ordersSeed,
  portfolioSeed,
  transfersSeed,
} from './customer-seeds'
import { seededState, seedOf } from './seed'

/**
 * What the home page shows first: the total, its past, and the latest
 * `latest` of each kind of movement.
 */
export function homeState(
  db: Db,
  customerId: string,
  { range, latest, now }: { range: ChartRange; latest: number; now: Date }
): Promise<DehydratedState> {
  return seededState([
    portfolioSeed(db, customerId, now),
    seedOf(
      '/api/v1/portfolio/history',
      { params: { query: { range } } },
      async () =>
        portfolioHistoryView(
          await portfolioHistoryOf(db, customerId, range, now)
        )
    ),
    transfersSeed(db, customerId, latest),
    ordersSeed(db, customerId, { limit: latest }),
    conversionsSeed(db, customerId, latest),
  ])
}
