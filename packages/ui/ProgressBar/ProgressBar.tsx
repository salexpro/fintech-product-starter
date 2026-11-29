import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const progressBarVariants = cva(
  'relative w-full overflow-hidden rounded-pill bg-surface-muted',
  {
    variants: {
      size: {
        sm: 'h-1',
        md: 'h-2',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

const fillTone = {
  brand: 'bg-brand',
  success: 'bg-success-100',
  warning: 'bg-warning-100',
  danger: 'bg-danger-100',
} as const

export interface ProgressBarProps
  extends
    Omit<ComponentProps<'div'>, 'children'>,
    VariantProps<typeof progressBarVariants> {
  /** Progress from 0 to max. Leave it out when the time left is unknown. */
  value?: number
  max?: number
  tone?: keyof typeof fillTone
  /** Names the bar for screen readers, for example "Verification progress". */
  'aria-label': string
}

export function ProgressBar({
  value,
  max = 100,
  tone = 'brand',
  size,
  className,
  ...props
}: ProgressBarProps) {
  const indeterminate = value === undefined
  const percent = indeterminate
    ? 0
    : Math.min(100, Math.max(0, (value / max) * 100))

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={
        indeterminate ? undefined : Math.min(max, Math.max(0, value))
      }
      className={cn(progressBarVariants({ size }), className)}
      {...props}
    >
      <div
        className={cn(
          'h-full rounded-pill transition-[width] duration-(--duration-slow) ease-standard',
          fillTone[tone],
          indeterminate && 'w-1/3 motion-safe:animate-pulse'
        )}
        style={indeterminate ? undefined : { width: `${percent}%` }}
      />
    </div>
  )
}
