/**
 * Where a chart draws things. Values come in as plain decimal strings,
 * like every amount in the kit, and go out as places in the plot: 0 is
 * the left or the top, 1 the right or the bottom.
 *
 * This is the one file of the kit in which a value becomes a number,
 * because a pixel is one. Nothing here is ever shown as text but the
 * ticks of an axis, and those are written from whole numbers.
 */

export interface ChartPoint {
  /** The moment, as an ISO string. */
  at: string
  /** The value, as a plain decimal string such as "127.2552". */
  value: string
}

export interface PlotPoint {
  x: number
  y: number
}

export interface PlotTick {
  /** The value, as a plain decimal string. */
  value: string
  y: number
}

export interface Plot {
  points: PlotPoint[]
  ticks: PlotTick[]
}

/** The line keeps this far from the top and the bottom of the plot. */
const PADDING = 0.06

/** A whole number times a power of ten, written out: 1275 and -1 is 127.5. */
function writeScaled(whole: number, exponent: number): string {
  const digits = Math.abs(whole).toString()
  const sign = whole < 0 ? '-' : ''
  if (exponent >= 0) {
    return whole === 0 ? '0' : sign + digits + '0'.repeat(exponent)
  }
  const padded = digits.padStart(1 - exponent, '0')
  return `${sign}${padded.slice(0, exponent)}.${padded.slice(exponent)}`
}

/** The leading digits of a step, the longest first. */
const UNITS = [5, 2, 1]

/**
 * Round values between two others, as near to `count` of them as steps of
 * 1, 2 or 5 times a power of ten allow. The text of each is written from
 * whole numbers, so an axis never reads 127.49999.
 */
export function niceTicks(
  low: number,
  high: number,
  count: number
): { value: string; at: number }[] {
  if (!(high > low) || count < 1) return []
  const largest = Math.floor(Math.log10(high - low))
  let best = { step: 0, unit: 1, exponent: 0, found: 0 }
  for (let exponent = largest; exponent > largest - 3; exponent -= 1) {
    for (const unit of UNITS) {
      const step = unit * 10 ** exponent
      const found = Math.floor(high / step) - Math.ceil(low / step) + 1
      // The longer step wins a tie: fewer lines
      if (Math.abs(found - count) < Math.abs(best.found - count)) {
        best = { step, unit, exponent, found }
      }
    }
  }
  const { step, unit, exponent, found } = best
  const first = Math.ceil(low / step)
  return Array.from({ length: found }, (_, index) => ({
    value: writeScaled((first + index) * unit, exponent),
    at: (first + index) * step,
  }))
}

/** The plot of a line: a place for each point and for a few round values. */
export function plotOf(
  points: readonly ChartPoint[],
  { tickCount = 3 }: { tickCount?: number } = {}
): Plot {
  if (points.length === 0) return { points: [], ticks: [] }
  const times = points.map(({ at }) => Date.parse(at))
  const values = points.map(({ value }) => Number(value))
  const [start, end] = [times[0], times[times.length - 1]]
  const low = Math.min(...values)
  const high = Math.max(...values)
  // A line that never moves runs through the middle
  const room = high > low ? (high - low) * PADDING : Math.abs(high) || 1
  const [bottom, top] = [low - room, high + room]
  const yOf = (value: number) => (top - value) / (top - bottom)
  return {
    points: values.map((value, index) => ({
      // One point alone stands at the end, where now is
      x: end > start ? (times[index] - start) / (end - start) : 1,
      y: yOf(value),
    })),
    ticks:
      high > low
        ? niceTicks(low, high, tickCount).map(({ value, at }) => ({
            value,
            y: yOf(at),
          }))
        : [{ value: points[0].value, y: yOf(high) }],
  }
}

/** The size of the box the paths are written in. */
export const PLOT_BOX = 1000

const place = (fraction: number) => Math.round(fraction * PLOT_BOX * 100) / 100

/** The line through the points, as the `d` of a path. */
export function linePath(points: readonly PlotPoint[]): string {
  if (points.length === 0) return ''
  // From the left edge, for a line with one point
  const from =
    points.length === 1 ? [{ x: 0, y: points[0].y }, ...points] : points
  return from
    .map(
      ({ x, y }, index) => `${index === 0 ? 'M' : 'L'}${place(x)} ${place(y)}`
    )
    .join('')
}

/** The area between the line and the bottom of the plot. */
export function areaPath(points: readonly PlotPoint[]): string {
  if (points.length === 0) return ''
  const left = points.length === 1 ? 0 : place(points[0].x)
  const right = place(points[points.length - 1].x)
  return `${linePath(points)}L${right} ${PLOT_BOX}L${left} ${PLOT_BOX}Z`
}

/** The index of the point nearest to a place along the plot. */
export function nearestPoint(points: readonly PlotPoint[], x: number): number {
  let best = 0
  points.forEach((point, index) => {
    if (Math.abs(point.x - x) < Math.abs(points[best].x - x)) best = index
  })
  return best
}
