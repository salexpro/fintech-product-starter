import { formatAmount } from '@acme/ui'

import type { ChartRange } from '~domain/market/history'

/**
 * The words around a chart: its axis, the time under the pointer and the
 * labels below it. Times are for the zone of the person who reads.
 */

const LOCALE = 'en-US'
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** The names of the ranges, for the switch and for a screen reader. */
export const RANGE_OPTIONS: Record<
  ChartRange,
  { value: ChartRange; label: string; name: string }
> = {
  '1D': { value: '1D', label: '1D', name: '1 day' },
  '1W': { value: '1W', label: '1W', name: '1 week' },
  '1M': { value: '1M', label: '1M', name: '1 month' },
  '3M': { value: '3M', label: '3M', name: '3 months' },
}

const timeOfDay = new Intl.DateTimeFormat(LOCALE, {
  hour: 'numeric',
  minute: '2-digit',
})
const dayAndTime = new Intl.DateTimeFormat(LOCALE, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const hour = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric' })
const day = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric' })
const month = new Intl.DateTimeFormat(LOCALE, { month: 'short' })

/** The moment under the pointer: "Dec 22, 3:00 PM". */
export const readingTime = (at: Date): string => dayAndTime.format(at)

export interface TimeLabel {
  at: Date
  label: string
  isMinor?: boolean
}

/** The start of a day, a number of days on, on the clock of this machine. */
const midnight = (of: Date, days = 0) =>
  new Date(of.getFullYear(), of.getMonth(), of.getDate() + days)

/** The labels under a chart, on whole hours, days, weeks or months. */
export function timeLabels(from: Date, to: Date): TimeLabel[] {
  const span = to.getTime() - from.getTime()
  const labels: TimeLabel[] = []
  const add = (
    next: (index: number) => Date,
    write: (at: Date) => string,
    isMinor: (at: Date, index: number) => boolean = () => false
  ) => {
    for (let index = 0; index < 100; index += 1) {
      const at = next(index)
      if (at > to) return
      if (at < from) continue
      labels.push({ at, label: write(at), isMinor: isMinor(at, index) })
    }
  }

  if (span > 45 * DAY_MS) {
    // The first of each month
    add(
      (index) => new Date(from.getFullYear(), from.getMonth() + index, 1),
      (at) => month.format(at)
    )
  } else if (span > 10 * DAY_MS) {
    // Every Monday
    const toMonday = (8 - from.getDay()) % 7
    add(
      (index) => midnight(from, toMonday + 7 * index),
      (at) => day.format(at)
    )
  } else if (span > 2 * DAY_MS) {
    add(
      (index) => midnight(from, index),
      (at) => day.format(at),
      (_, index) => index % 2 === 0
    )
  } else if (span > 3 * HOUR_MS) {
    const every = span > 12 * HOUR_MS ? 6 : 2
    add(
      (index) => {
        const at = midnight(from)
        at.setHours(index * every)
        return at
      },
      (at) => hour.format(at)
    )
  } else if (span > 10 * 60 * 1000) {
    const every = span > HOUR_MS ? 30 : 10
    add(
      (index) => {
        const at = new Date(from)
        at.setMinutes(index * every, 0, 0)
        return at
      },
      (at) => timeOfDay.format(at)
    )
  }
  return labels
}

/** Dollars with their cents: "3650.12" as "$3,650.12". */
export const dollars = (value: string): string => {
  const amount = formatAmount(value, { minDecimals: 2, maxDecimals: 2 })
  return amount ? `${amount.sign < 0 ? '−' : ''}$${amount.digits}` : value
}

const SIZES = [
  ['B', 1_000_000_000n],
  ['M', 1_000_000n],
  ['K', 1_000n],
] as const

/**
 * Dollars as short as they go without losing any: "$14K", "$1.35M", "$0.50".
 * A mark of an axis stands on its line, so it is never rounded.
 */
export function shortDollars(value: string): string {
  if (!/^\d+$/.test(value)) return dollars(value)
  const whole = BigInt(value)
  const size = SIZES.find(
    ([, one]) => whole >= one && whole % (one / 100n) === 0n
  )
  if (!size) return `$${formatAmount(value)?.digits ?? value}`
  const [letter, one] = size
  const hundredths = whole / (one / 100n)
  const rest = String(hundredths % 100n)
    .padStart(2, '0')
    .replace(/0+$/, '')
  return `$${hundredths / 100n}${rest && `.${rest}`}${letter}`
}

/**
 * A value of a dollar axis, as short as all of them allow: "$14K" for
 * whole thousands, "$126" for whole dollars, "$18.50" for the rest.
 */
export function axisDollars(value: string, all: readonly string[]): string {
  const isWhole = all.every((one) => /^-?\d+$/.test(one))
  if (isWhole && all.some((one) => one.length > 4)) {
    if (all.every((one) => /(^|\d)000$|^0$/.test(one))) {
      return shortDollars(value)
    }
  }
  const amount = formatAmount(value, { minDecimals: isWhole ? 0 : 2 })
  return amount ? `$${amount.digits}` : value
}
