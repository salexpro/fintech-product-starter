'use client'

import {
  useId,
  useMemo,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import {
  areaPath,
  linePath,
  nearestPoint,
  PLOT_BOX,
  plotOf,
  type ChartPoint,
} from '../lib/chart'
import { cn } from '../lib/cn'
import { useHydrated } from '../lib/use-hydrated'

export type { ChartPoint } from '../lib/chart'

export const lineChartVariants = cva('', {
  variants: {
    tone: {
      brand: 'text-brand-fg',
      positive: 'text-positive',
      negative: 'text-negative',
    },
  },
  defaultVariants: { tone: 'brand' },
})

/** A label under the plot, at a moment. */
export interface TimeTick {
  at: Date
  label: string
  /** Left out where there is little room, such as on a phone. */
  isMinor?: boolean
}

export interface LineChartProps
  extends
    Omit<ComponentProps<'figure'>, 'children'>,
    VariantProps<typeof lineChartVariants> {
  /** Oldest first. Two or more, and one draws a level line. */
  points: readonly ChartPoint[]
  /** What the line is, for a screen reader: "Price of ACME, past week". */
  label: string
  /** Writes a value for people: "127.2552" as "$127.26". */
  formatValue: (value: string) => string
  /** Writes a moment for people, in the zone of the person who reads. */
  formatTime: (at: Date) => string
  /** Writes a value of the axis. All of them are passed along, so they can agree on their decimals. */
  formatTick?: (value: string, all: readonly string[]) => string
  /** The labels under the plot. Asked in the browser only. */
  timeTicks?: (from: Date, to: Date) => readonly TimeTick[]
  /** Another line is being loaded: this one stays, and steps back. */
  loading?: boolean
  /** The height of the plot. */
  plotClassName?: string
}

/** Rows of the table a screen reader can read instead of the line. */
const TABLE_ROWS = 12

/** How far Page Up and Page Down go. */
const PAGE = 10

/** The part of the time axis at each end that takes no label. */
const EDGE = 0.03

/** Points spread over the whole line, the first and the last among them. */
function sampleOf(points: readonly ChartPoint[]): ChartPoint[] {
  if (points.length <= TABLE_ROWS) return [...points]
  const last = points.length - 1
  return Array.from(
    { length: TABLE_ROWS },
    (_, row) => points[Math.round((row * last) / (TABLE_ROWS - 1))]
  )
}

/**
 * One line over time: a price, or what somebody has in all.
 *
 * - **Few things.** The line, a faint wash under it, a dashed line at the
 *   value it started from, and a few quiet labels. The colour is the
 *   caller's to choose. It never says alone what the line does: put the
 *   change with its sign next to the chart.
 * - **A reading anywhere.** Under the pointer, or a finger that moves
 *   sideways, the nearest point is marked and its value and time are
 *   written above it. The keyboard does the same: the plot takes the
 *   focus, the arrow keys go from point to point, Page Up and Page Down
 *   ten at a time, Home and End to the ends. A screen reader hears each
 *   as the value of a slider, and has a table with points of the whole
 *   line.
 * - **Drawn on the server.** The line is a path in a box that stretches,
 *   and the marks and labels are placed in percent, so nothing is
 *   measured and nothing moves when the page comes alive. Times are for
 *   the zone of the person who reads, which the server does not know:
 *   they are written in the browser, in a place that is kept for them.
 *
 * Values are decimal strings and are written by `formatValue`, never by
 * the chart. It turns them into numbers for one thing, to know where to
 * draw.
 */
export function LineChart({
  points,
  label,
  formatValue,
  formatTime,
  formatTick = formatValue,
  timeTicks,
  loading = false,
  tone,
  plotClassName,
  className,
  ...props
}: LineChartProps) {
  const washId = useId()
  const isLive = useHydrated()
  const plot = useMemo(() => plotOf(points), [points])
  const [reading, setReading] = useState<number | null>(null)

  if (points.length === 0) return null
  const last = points.length - 1
  const at = reading === null ? null : Math.min(reading, last)
  const read = (index: number) =>
    `${formatValue(points[index].value)}, ${formatTime(new Date(points[index].at))}`

  const followPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0) return
    const along = (event.clientX - box.left) / box.width
    setReading(nearestPoint(plot.points, along))
  }

  const followKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = at ?? last
    const to = {
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      PageDown: from - PAGE,
      PageUp: from + PAGE,
      Home: 0,
      End: last,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setReading(Math.min(last, Math.max(0, to)))
  }

  const [first, end] = [plot.points[0], plot.points[last]]
  const from = new Date(points[0].at)
  const to = new Date(points[last].at)
  const span = to.getTime() - from.getTime()
  const tickValues = plot.ticks.map((tick) => tick.value)
  const percent = (fraction: number) => `${fraction * 100}%`

  return (
    <figure
      data-slot="line-chart"
      className={cn(
        'relative m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3',
        lineChartVariants({ tone }),
        className
      )}
      {...props}
    >
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at ?? last}
        aria-valuetext={isLive ? read(at ?? last) : undefined}
        aria-busy={loading || undefined}
        onPointerDown={followPointer}
        onPointerMove={followPointer}
        onPointerLeave={() => setReading(null)}
        onPointerCancel={() => setReading(null)}
        onKeyDown={followKeys}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) {
            setReading((current) => current ?? last)
          }
        }}
        onBlur={() => setReading(null)}
        className={cn(
          // A finger that moves up or down still scrolls the page
          'relative h-56 cursor-crosshair touch-pan-y rounded-control pt-7 outline-none select-none',
          'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-surface',
          plotClassName
        )}
      >
        <div className="relative size-full">
          {plot.ticks.map((tick) => (
            <span
              key={tick.value}
              aria-hidden
              className="absolute inset-x-0 h-px bg-border"
              style={{ top: percent(tick.y) }}
            />
          ))}
          <span
            aria-hidden
            data-slot="baseline"
            className="absolute inset-x-0 border-t border-dashed border-border-strong"
            style={{ top: percent(first.y) }}
          />
          {/* The words stay readable while another line is on its way */}
          <div
            aria-hidden
            data-slot="drawing"
            className={cn(
              'absolute inset-0 transition-opacity duration-(--duration-base) ease-standard motion-reduce:transition-none',
              loading && 'opacity-50'
            )}
          >
            <svg
              viewBox={`0 0 ${PLOT_BOX} ${PLOT_BOX}`}
              preserveAspectRatio="none"
              className="absolute inset-0 size-full overflow-visible"
            >
              <defs>
                <linearGradient id={washId} x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0"
                    stopColor="currentColor"
                    stopOpacity="0.14"
                  />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={areaPath(plot.points)} fill={`url(#${washId})`} />
              <path
                d={linePath(plot.points)}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {at === null ? (
              <Dot x={end.x} y={end.y} isEnd />
            ) : (
              <>
                <span
                  className="absolute inset-y-0 w-px -translate-x-1/2 bg-border-strong"
                  style={{ left: percent(plot.points[at].x) }}
                />
                <Dot x={plot.points[at].x} y={plot.points[at].y} />
              </>
            )}
          </div>
          {at !== null && (
            <span
              aria-hidden
              data-slot="reading"
              className="absolute bottom-full flex items-baseline gap-2 pb-1.5 text-caption whitespace-nowrap text-fg-muted"
              // Moved by as much of its own width as it is along the
              // plot, so it is over the point and never past an edge
              style={{
                left: percent(plot.points[at].x),
                transform: `translateX(-${percent(plot.points[at].x)})`,
              }}
            >
              <span className="text-label text-fg tabular-nums">
                {formatValue(points[at].value)}
              </span>
              {formatTime(new Date(points[at].at))}
            </span>
          )}
        </div>
      </div>
      <div aria-hidden className="relative mt-7 min-w-10 shrink-0">
        {/* Wide enough for the widest label, and the same on the server */}
        <span className="invisible block h-0 text-caption tabular-nums">
          {tickValues
            .map((value) => formatTick(value, tickValues))
            .reduce((a, b) => (b.length > a.length ? b : a), '')}
        </span>
        {plot.ticks.map((tick) => (
          <span
            key={tick.value}
            className="absolute right-0 -translate-y-1/2 text-caption whitespace-nowrap text-fg-subtle tabular-nums"
            style={{ top: percent(tick.y) }}
          >
            {formatTick(tick.value, tickValues)}
          </span>
        ))}
      </div>
      <div aria-hidden data-slot="time-axis" className="relative mt-2 h-4">
        {isLive &&
          span > 0 &&
          timeTicks?.(from, to).map((tick) => {
            const x = (tick.at.getTime() - from.getTime()) / span
            // No room for a whole label at the very ends
            if (x < EDGE || x > 1 - EDGE) return null
            return (
              <span
                key={tick.at.getTime()}
                className={cn(
                  'absolute -translate-x-1/2 text-caption whitespace-nowrap text-fg-subtle',
                  tick.isMinor && 'max-sm:hidden'
                )}
                style={{ left: percent(x) }}
              >
                {tick.label}
              </span>
            )
          })}
      </div>
      {isLive && (
        // In a box of its own: a table is as wide as its words, also when
        // it is hidden, and would widen the page of a phone
        <div className="sr-only">
          <table>
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {sampleOf(points).map((point) => (
                <tr key={point.at}>
                  <th scope="row">{formatTime(new Date(point.at))}</th>
                  <td>{formatValue(point.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  )
}

/**
 * A mark on the line, with a ring in the colour of the card where the
 * line passes under it. At its end the line does not.
 */
function Dot({
  x,
  y,
  isEnd = false,
}: {
  x: number
  y: number
  isEnd?: boolean
}) {
  return (
    <span
      data-slot="dot"
      className={cn(
        'absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-current',
        !isEnd && 'ring-2 ring-surface'
      )}
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
    />
  )
}
