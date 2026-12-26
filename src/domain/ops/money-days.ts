import { ASSETS, isAssetCode } from '../money/assets'
import { rescale } from '../money/decimal'

/**
 * The days the home of the ops console counts money by. They are days in
 * UTC, as the bank's are, so a day here is the same day in
 * reconciliation, wherever the person who looks at it is.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** How many days the chart shows, today among them: four weeks. */
export const MONEY_DAYS = 28

/** The day a time is on: "2026-12-24". */
export const utcDayOf = (at: Date): string => at.toISOString().slice(0, 10)

export interface MoneyWindow {
  /** When the first day begins. */
  from: Date
  /** When today began. */
  today: Date
  /** This time yesterday: what today so far is compared with. */
  thisTimeYesterday: Date
  /** Every day, the oldest first. The last one is today. */
  days: readonly string[]
}

/** The last `count` days, as they stand at `now`. */
export function moneyWindow(now: Date, count = MONEY_DAYS): MoneyWindow {
  const today = new Date(`${utcDayOf(now)}T00:00:00.000Z`)
  const daysAgo = (days: number) => new Date(+today - days * DAY_MS)
  return {
    from: daysAgo(count - 1),
    today,
    thisTimeYesterday: new Date(+now - DAY_MS),
    days: Array.from({ length: count }, (_, index) =>
      utcDayOf(daysAgo(count - 1 - index))
    ),
  }
}

/**
 * An amount of an asset in cents, to add up what moved in more than one.
 * One ACUSD counts as one dollar, as in SECOND_APPROVAL_FROM. Add up the
 * amounts of one asset first: this rounds, half a cent up. A share is
 * worth what the market says it is, so it has no place in such a sum.
 */
export function inCents(asset: string, units: bigint): bigint {
  if (!isAssetCode(asset) || ASSETS[asset].kind === 'equity') {
    throw new RangeError(`${asset} is not worth one dollar a piece`)
  }
  return rescale(units, ASSETS[asset].scale, ASSETS.USD.scale, 'half-up')
}
