import type { BarChartBar } from '@acme/ui'
import { formatDecimal, parseDecimal } from '~domain/money/decimal'
import { shortDollars } from '~lib/chart-words'

import type { OpsMoney } from './overview-query'

/** The figures come in dollars, with their cents. */
const CENTS = 2
const cents = (amount: string) => parseDecimal(amount, CENTS)

/** What an amount is more than another, below zero when it is less. */
export const changeOf = (now: string, before: string): string =>
  formatDecimal(cents(now) - cents(before), CENTS)

const sumOf = (amounts: readonly string[]): string =>
  formatDecimal(
    amounts.reduce((sum, amount) => sum + cents(amount), 0n),
    CENTS
  )

type Day = NonNullable<OpsMoney['settled']>['days'][number]

/** Both sides added up, over every day the chart shows. */
export const totalsOf = (days: readonly Day[]) => ({
  in: sumOf(days.map((day) => day.in)),
  out: sumOf(days.map((day) => day.out)),
})

// The days are the bank's, in UTC, wherever the reader is
const long = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const short = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** Dollars for the height of a bar. No amount a person reads goes this way. */
const heightOf = (amount: string) => Number(cents(amount) / 100n)

/**
 * The days as bars, each with its amounts as they are read. Today is named,
 * and so is the same day of each week before, counted back from today.
 */
export function barsOf(
  days: readonly Day[],
  write: (amount: string) => string
): BarChartBar[] {
  return days.map((day, index) => {
    const at = new Date(`${day.day}T00:00:00.000Z`)
    const daysAgo = days.length - 1 - index
    const label = long.format(at)
    return {
      id: day.day,
      up: heightOf(day.in),
      down: heightOf(day.out),
      reading: {
        label: daysAgo === 0 ? `Today, ${label}` : label,
        up: write(day.in),
        down: write(day.out),
      },
      ...(daysAgo % 7 === 0 && {
        tick: daysAgo === 0 ? 'Today' : short.format(at),
      }),
    }
  })
}

/** A mark of the axis, short: "$5K", and "$0.50" on a quiet day. */
export const dollarTick = (dollars: number): string =>
  shortDollars(String(dollars))
