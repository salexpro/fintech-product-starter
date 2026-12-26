import { ASSETS } from '~domain/money/assets'
import { divide, formatDecimal, parseDecimal } from '~domain/money/decimal'

import type { ApiPortfolioHistory } from './portfolio-queries'

const cents = (dollars: string) => parseDecimal(dollars, ASSETS.USD.scale)
const written = (units: bigint) => formatDecimal(units, ASSETS.USD.scale)

/** Dollars less dollars, both as the API sends them. "-1.50" for a loss. */
export function subtract(from: string, amount: string): string {
  return written(cents(from) - cents(amount))
}

/** The same amount on its way out: "150.00" as "-150.00". */
export const negative = (amount: string): string => written(-cents(amount))

/**
 * What the prices did to the total over the range, up to the total on
 * screen. The history says it up to its own last point, which is up to a
 * minute old, and the three figures have to add up to what is shown.
 */
export function gainOf(
  { points, since, moneyIn, moneyOut }: ApiPortfolioHistory,
  total: string
): string {
  const first = points[0]?.total ?? '0.00'
  const start = since === null ? cents(first) : 0n
  return written(cents(total) - start - cents(moneyIn) + cents(moneyOut))
}

/** What part of `total` an amount is, in percent with one decimal: "12.6". */
export function shareOf(amount: string, total: string): string {
  return formatDecimal(
    divide(cents(amount) * 1_000n, cents(total), 'half-up'),
    1
  )
}
