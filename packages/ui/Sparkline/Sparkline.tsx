import type { ComponentProps } from 'react'
import { type VariantProps } from 'class-variance-authority'

import { linePath, PLOT_BOX, plotOf, type ChartPoint } from '../lib/chart'
import { cn } from '../lib/cn'
import { lineChartVariants } from '../LineChart'

export interface SparklineProps
  extends
    Omit<ComponentProps<'svg'>, 'children' | 'points'>,
    VariantProps<typeof lineChartVariants> {
  /** Oldest first. */
  points: readonly ChartPoint[]
}

/**
 * The shape of a line in the height of a row, for a list of things that
 * each moved. It has no labels and is hidden from a screen reader: the
 * row says the change itself, with its sign, next to it.
 */
export function Sparkline({
  points,
  tone,
  className,
  ...props
}: SparklineProps) {
  const plot = plotOf(points, { tickCount: 0 })
  const start = plot.points[0]
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${PLOT_BOX} ${PLOT_BOX}`}
      preserveAspectRatio="none"
      className={cn(
        'h-8 w-24 shrink-0 overflow-visible',
        lineChartVariants({ tone }),
        className
      )}
      {...props}
    >
      {start && (
        <line
          x1="0"
          x2={PLOT_BOX}
          y1={start.y * PLOT_BOX}
          y2={start.y * PLOT_BOX}
          className="stroke-border-strong"
          strokeWidth="1"
          strokeDasharray="2 3"
          vectorEffect="non-scaling-stroke"
        />
      )}
      <path
        d={linePath(plot.points)}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
