'use client'

import { keepPreviousData } from '@tanstack/react-query'

import type { ChartRange } from '~domain/market/history'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type ApiPosition = components['schemas']['Position']
export type ApiPortfolio =
  paths['/api/v1/portfolio']['get']['responses'][200]['content']['application/json']
export type ApiPortfolioHistory =
  paths['/api/v1/portfolio/history']['get']['responses'][200]['content']['application/json']

/** What the customer has in all, and of each asset. */
export const portfolioQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/portfolio',
  {},
  readPolicy('getPortfolio')
)

/** The key both start with is the path, so one call refreshes them. */
export const portfolioQueryKey = portfolioQueryOptions.queryKey

/**
 * The total over a range. While another range loads, the line on screen
 * stays, so the card never empties.
 */
export function portfolioHistoryQueryOptions(range: ChartRange) {
  return $api.queryOptions(
    'get',
    '/api/v1/portfolio/history',
    { params: { query: { range } } },
    {
      ...readPolicy('getPortfolioHistory'),
      placeholderData: keepPreviousData,
    }
  )
}
