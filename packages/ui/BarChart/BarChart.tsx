'use client'

import {
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'

import { cn } from '../lib/cn'
import { barScale } from './scale'

/** What is read off the chart: the names and the values as people read them. */
export interface BarChartReading {
  /** What it is of, such as "Thu, Dec 24" or "Last 4 weeks". */
  label: string
  /** The values, formatted: "$1,250.00". */
  up: string
  down: string
}

export interface BarChartBar {
  /** Unique in the chart, such as the day. */
  id: string
  /**
   * How far the bars go up and down from the line, both at zero or above.
   * For the height only: what a person reads is in `reading`.
   */
  up: number
  down: number
  reading: BarChartReading
  /** A short word under the bar, for one in every few. */
  tick?: string
}

export interface BarChartProps {
  /** The bars, left to right. Made for two weeks of days or more. */
  bars: readonly BarChartBar[]
  /** What the two sides are, such as In and Out. */
  names: { up: string; down: string }
  /** What the chart shows, for screen readers: it names the table. */
  label: string
  /** What one bar is, for the control that moves along them: "Day". */
  barName: string
  /** Read while no bar is looked at, such as the sums of all of them. */
  summary: BarChartReading
  /** Writes a mark of the axis, always zero or above: 5000 as "$5K". */
  formatTick: (value: number) => string
  /** The height of the bars' part in pixels. */
  height?: number
  className?: string
}

/** The part of its place a bar takes. The rest is the gap to the next. */
const BAR_PART = 0.62
/** No bar gets wider than this, however few there are. */
const WIDEST_BAR = 24
const ROUND = 3

const percent = (part: number) => `${part * 100}%`

/**
 * One bar, from the line outwards, round at its end and square at the line.
 * The box around it cuts off the round corners that lie past the line, so
 * it needs no path and no width in pixels: the browser draws it as wide as
 * the place it gets, on the server's markup too.
 */
function Bar({
  x,
  width,
  top,
  height,
  side,
  className,
}: {
  x: number
  width: number
  top: number
  height: number
  side: 'up' | 'down'
  className: string
}) {
  return (
    <svg
      x={percent(x)}
      width={percent(width)}
      y={top}
      height={height}
      overflow="hidden"
    >
      <rect
        width="100%"
        height={height + ROUND}
        y={side === 'up' ? 0 : -ROUND}
        rx={ROUND}
        className={className}
      />
    </svg>
  )
}

/**
 * The place the widest of some words takes, without the words. They are
 * written by the style, so the page has each of them only where it is read.
 */
function Room({ for: words }: { for: readonly string[] }) {
  return (
    <span className="inline-grid">
      {[...new Set(words)].map((one) => (
        <span
          key={one}
          data-words={one}
          className="col-start-1 row-start-1 before:content-[attr(data-words)]"
        />
      ))}
    </span>
  )
}

/** The legend with the values: of all the bars, or of the one looked at. */
function ReadingLine({
  names,
  label,
  up,
  down,
  className,
  ...props
}: {
  names: BarChartProps['names']
  label: ReactNode
  up: ReactNode
  down: ReactNode
  className?: string
  'data-slot'?: string
}) {
  const values = { up, down }
  return (
    <div
      className={cn(
        'col-start-1 row-start-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1',
        className
      )}
      {...props}
    >
      <span className="text-fg-muted">{label}</span>
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        {(['up', 'down'] as const).map((side) => (
          <span key={side} className="inline-flex items-baseline gap-1.5">
            <span
              className={cn(
                'size-2 rounded-[2px]',
                side === 'up' ? 'bg-brand-fg' : 'bg-border-strong'
              )}
            />
            <span className="text-fg-muted">{names[side]}</span>
            <span className="font-medium text-fg tabular-nums">
              {values[side]}
            </span>
          </span>
        ))}
      </span>
    </div>
  )
}

/**
 * Two amounts for each day, or any other row of equal steps: one side goes
 * up from a line and the other down, on one scale. So the side says which
 * is which, and the colour only repeats it.
 *
 * - The line above the bars is the legend and the reading in one. It has
 *   the sums, and the values of a bar while the pointer is over it. No box
 *   follows the pointer, and nothing moves: on a phone the line takes as
 *   many rows as the widest reading needs, whichever is shown.
 * - It is one stop for the Tab key. The arrow keys go from bar to bar, and
 *   Home and End to the first and the last.
 * - Every value is in a table that only a screen reader meets.
 * - It is drawn with parts of its width, so the server's markup is right at
 *   any width and does not jump. Nothing in it moves by itself.
 */
export function BarChart({
  bars,
  names,
  label,
  barName,
  summary,
  formatTick,
  height = 120,
  className,
}: BarChartProps) {
  const [looked, setLooked] = useState<number | null>(null)
  if (bars.length === 0) return null

  const scale = barScale(bars)
  const zero = scale.at(0) * height
  const place = 1 / bars.length
  const last = bars.length - 1
  // The bars can be fewer than they were when one was looked at
  const at = looked === null ? null : Math.min(looked, last)
  const reading = at === null ? summary : bars[at].reading
  const readings = [summary, ...bars.map((bar) => bar.reading)]

  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0) return
    const index = Math.floor(
      ((event.clientX - box.left) / box.width) * bars.length
    )
    setLooked(Math.min(last, Math.max(0, index)))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = at ?? last
    const to = {
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      Home: 0,
      End: last,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setLooked(Math.min(last, Math.max(0, to)))
  }

  return (
    <div className={cn('relative flex flex-col gap-4', className)}>
      <div aria-hidden className="grid text-body-sm">
        <ReadingLine
          names={names}
          label={<Room for={readings.map((one) => one.label)} />}
          up={<Room for={readings.map((one) => one.up)} />}
          down={<Room for={readings.map((one) => one.down)} />}
          className="invisible"
        />
        <ReadingLine data-slot="reading" names={names} {...reading} />
      </div>

      <div className="flex gap-3">
        <div aria-hidden className="relative w-8 shrink-0" style={{ height }}>
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2 text-caption whitespace-nowrap text-fg-subtle tabular-nums"
              style={{ top: percent(scale.at(tick)) }}
            >
              {formatTick(Math.abs(tick))}
            </span>
          ))}
        </div>
        <div
          className="min-w-0 flex-1"
          style={{ maxWidth: (bars.length * WIDEST_BAR) / BAR_PART }}
        >
          <div
            role="slider"
            tabIndex={0}
            aria-label={barName}
            aria-orientation="horizontal"
            aria-valuemin={1}
            aria-valuemax={bars.length}
            aria-valuenow={(at ?? last) + 1}
            aria-valuetext={spoken(bars[at ?? last].reading, names)}
            onPointerMove={onPointer}
            onPointerDown={onPointer}
            onPointerLeave={() => setLooked(null)}
            onFocus={(event) => {
              // A press of the pointer has said which one already
              if (event.currentTarget.matches(':focus-visible')) {
                setLooked((now) => now ?? last)
              }
            }}
            onBlur={() => setLooked(null)}
            onKeyDown={onKeyDown}
            // An outline, since the offset of a ring paints over the lines
            className="touch-pan-y rounded-control outline-offset-4 outline-ring focus-visible:outline-2"
          >
            <svg
              aria-hidden
              width="100%"
              height={height}
              className="block overflow-visible"
            >
              {at !== null && (
                <rect
                  x={percent(at * place)}
                  width={percent(place)}
                  height={height}
                  className="fill-surface-hover"
                />
              )}
              {scale.ticks.map((tick) => (
                <line
                  key={tick}
                  x1="0"
                  x2="100%"
                  // Between two pixels, so that a line of one is one
                  y1={Math.round(scale.at(tick) * height) + 0.5}
                  y2={Math.round(scale.at(tick) * height) + 0.5}
                  className={
                    tick === 0 ? 'stroke-border-strong' : 'stroke-border'
                  }
                />
              ))}
              {bars.map((bar, index) => {
                const box = {
                  x: (index + (1 - BAR_PART) / 2) * place,
                  width: BAR_PART * place,
                }
                // A small amount next to a large one is still there to see
                const up = Math.max(2, zero - scale.at(bar.up) * height)
                const down = Math.max(2, scale.at(-bar.down) * height - zero)
                return (
                  <g key={bar.id}>
                    {bar.up > 0 && (
                      <Bar
                        {...box}
                        side="up"
                        top={zero - up}
                        height={up}
                        className="fill-brand-fg"
                      />
                    )}
                    {bar.down > 0 && (
                      <Bar
                        {...box}
                        side="down"
                        top={zero + 1}
                        height={down}
                        className="fill-border-strong"
                      />
                    )}
                  </g>
                )
              })}
            </svg>
          </div>
          <div aria-hidden className="relative mt-2 h-4">
            {bars.map(
              (bar, index) =>
                bar.tick && (
                  <span
                    key={bar.id}
                    className={cn(
                      'absolute text-caption whitespace-nowrap text-fg-subtle',
                      // The ones at the ends stay inside the chart
                      index === 0
                        ? 'left-0'
                        : index === last
                          ? 'right-0'
                          : '-translate-x-1/2'
                    )}
                    style={
                      index === 0 || index === last
                        ? undefined
                        : { left: percent((index + 0.5) * place) }
                    }
                  >
                    {bar.tick}
                  </span>
                )
            )}
          </div>
        </div>
      </div>

      {/* In a box of its own: a table is as wide as its words, also when it
          is hidden, and would widen the page of a phone */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{barName}</th>
              <th scope="col">{names.up}</th>
              <th scope="col">{names.down}</th>
            </tr>
          </thead>
          <tbody>
            {bars.map(({ id, reading: { label: name, up, down } }) => (
              <tr key={id}>
                <th scope="row">{name}</th>
                <td>{up}</td>
                <td>{down}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** A bar as it is said: "Thu, Dec 24: In $1,250.00, Out $30.00". */
const spoken = (
  { label, up, down }: BarChartReading,
  names: BarChartProps['names']
) => `${label}: ${names.up} ${up}, ${names.down} ${down}`
