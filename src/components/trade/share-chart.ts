import type { ChartPoint } from '@acme/ui'
import { CHART_RANGES, type ChartRange } from '~domain/market/history'

import type { ApiQuote } from './types'

/** The range the page of a share opens with, and that a list row draws. */
export const FIRST_RANGE: ChartRange = '1D'
export const SHARE_RANGES = CHART_RANGES

/** How many open orders the page of a share lists. */
export const OPEN_ORDERS = 10

/** A list of prices as GET /api/v1/instruments/{symbol}/history has them. */
export interface PriceHistory {
  points: readonly { at: string; price: string }[]
}

/**
 * The points of a price chart, ending at the quote beside it. The past is
 * asked for once a minute and the quote every few seconds, so the last
 * point is the quote's own.
 */
export function chartPoints(
  history: PriceHistory | undefined,
  quote: ApiQuote | undefined
): ChartPoint[] {
  const points = (history?.points ?? []).map(({ at, price }) => ({
    at,
    value: price,
  }))
  const last = points.at(-1)
  if (!last || !quote || quote.asOf <= last.at) return points
  return [...points.slice(0, -1), { at: quote.asOf, value: quote.price }]
}
