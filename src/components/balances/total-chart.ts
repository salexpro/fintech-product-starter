import type { ChartPoint } from '@acme/ui'
import type { ChartRange } from '~domain/market/history'

import type { ApiPortfolio, ApiPortfolioHistory } from './portfolio-queries'

/** How far back the chart of a total goes. A day of it is one flat line. */
export const TOTAL_RANGES = ['1W', '1M', '3M'] as const satisfies ChartRange[]
export type TotalRange = (typeof TOTAL_RANGES)[number]
export const FIRST_RANGE: TotalRange = '1M'

/**
 * The points of the chart, ending at the total that stands above it. The
 * history is asked for less often than the total, so the last point is
 * the total's own.
 */
export function pointsOf(
  history: ApiPortfolioHistory,
  portfolio: ApiPortfolio | undefined
): ChartPoint[] {
  const points = history.points.map(({ at, total }) => ({ at, value: total }))
  const last = points.at(-1)
  if (!last || !portfolio || portfolio.total === null) return points
  if (portfolio.asOf <= last.at) return points
  return [
    ...points.slice(0, -1),
    { at: portfolio.asOf, value: portfolio.total },
  ]
}
