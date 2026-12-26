/**
 * The stretches of time a chart can show, and the moments it is drawn
 * at. A chart of a price and one of a customer's total take them from
 * here, so the two never mean something else by "the past day".
 */

export const CHART_RANGES = ['1D', '1W', '1M', '3M'] as const
export type ChartRange = (typeof CHART_RANGES)[number]

export function isChartRange(value: unknown): value is ChartRange {
  return (CHART_RANGES as readonly unknown[]).includes(value)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How long each range is, in milliseconds. A month is 30 days. */
export const CHART_RANGE_MS: Record<ChartRange, number> = {
  '1D': DAY,
  '1W': 7 * DAY,
  '1M': 30 * DAY,
  '3M': 90 * DAY,
}

/** The range in words, after a figure: "+$1.20 past day". */
export const CHART_RANGE_WORDS: Record<ChartRange, string> = {
  '1D': 'past day',
  '1W': 'past week',
  '1M': 'past month',
  '3M': 'past 3 months',
}

/** The time from one point to the next. The finest that is enough is used. */
const STEPS_MS = [
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  4 * HOUR,
  6 * HOUR,
  12 * HOUR,
] as const

/** The most steps a chart takes: a point for every few pixels. */
const MOST_STEPS = 180

/** Moments spread evenly from `from` to `to`, both of them included. */
export interface Moments {
  from: Date
  to: Date
  /** How many there are, two or more. One when `from` is `to`. */
  points: number
}

/** The moments themselves, oldest first. */
export function momentsOf({ from, to, points }: Moments): Date[] {
  const start = from.getTime()
  const span = to.getTime() - start
  if (!Number.isSafeInteger(span) || span < 0) {
    throw new RangeError('Moments go from a time to the same time or a later')
  }
  if (
    !Number.isSafeInteger(points) ||
    points < 1 ||
    (points === 1) !== (span === 0)
  ) {
    throw new RangeError('Moments are two or more, or one for a single time')
  }
  if (points === 1) return [from]
  const last = points - 1
  return Array.from({ length: points }, (_, index) => {
    const along = span * index
    // Whole division, so every moment is a whole millisecond
    return new Date(start + (along - (along % last)) / last)
  })
}

const floorTo = (ms: number, step: number) => ms - (ms % step)

/**
 * The moments of a chart of `range` that ends at `now`.
 *
 * They fall on whole steps of the clock: the hour, for a week. So the
 * past does not change its shape each time the chart is asked for, and
 * two charts asked for within one step start at the same moment. They
 * begin a full range before `now` or a little earlier, and end at the
 * last whole step. The price or the total of `now` itself is the
 * caller's to add.
 *
 * `since` is when there first was something to show. When that is
 * inside the range, the chart begins at the first whole step after it,
 * with finer steps for a shorter time. Null when not even one whole
 * step has passed since.
 */
export function chartMoments(
  range: ChartRange,
  now: Date,
  since: Date | null = null
): Moments | null {
  const end = now.getTime()
  const full = end - CHART_RANGE_MS[range]
  const isYoung = since !== null && since.getTime() > full
  const start = isYoung ? since.getTime() : full
  const step =
    STEPS_MS.find((ms) => end - start <= ms * MOST_STEPS) ?? STEPS_MS.at(-1)!
  const to = floorTo(end, step)
  const from = isYoung ? floorTo(start + step - 1, step) : floorTo(start, step)
  if (from > to) return null
  return {
    from: new Date(from),
    to: new Date(to),
    points: (to - from) / step + 1,
  }
}
