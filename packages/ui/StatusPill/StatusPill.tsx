import type { ComponentProps, ReactNode } from 'react'
import { cva } from 'class-variance-authority'

import { cn } from '../lib/cn'

/** The lifecycle states a transfer or order can show to a person. */
export const STATUS_PILL_STATUSES = [
  'pending',
  'processing',
  'settled',
  'failed',
  'held',
  'review',
  'cancelled',
] as const

export type StatusPillStatus = (typeof STATUS_PILL_STATUSES)[number]

type Tone = 'neutral' | 'info' | 'success' | 'danger' | 'warning'

const statusConfig: Record<
  StatusPillStatus,
  { label: string; tone: Tone; dot: 'solid' | 'pulse' | 'hollow' }
> = {
  pending: { label: 'Pending', tone: 'neutral', dot: 'solid' },
  processing: { label: 'Processing', tone: 'info', dot: 'pulse' },
  settled: { label: 'Settled', tone: 'success', dot: 'solid' },
  failed: { label: 'Failed', tone: 'danger', dot: 'solid' },
  held: { label: 'On hold', tone: 'warning', dot: 'solid' },
  // Amber as on hold is: both wait for a person
  review: { label: 'In review', tone: 'warning', dot: 'pulse' },
  cancelled: { label: 'Cancelled', tone: 'neutral', dot: 'hollow' },
}

export const statusPillVariants = cva(
  'inline-flex h-5 shrink-0 items-center gap-1 rounded-tag px-2 text-caption font-medium whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'bg-surface-muted text-fg-muted',
        info: 'bg-info-10 text-info-100',
        success: 'bg-success-10 text-success-100',
        danger: 'bg-danger-10 text-danger-100',
        warning: 'bg-warning-10 text-warning-100',
      },
    },
  }
)

export interface StatusPillProps extends Omit<
  ComponentProps<'span'>,
  'children'
> {
  status: StatusPillStatus
  /** Replaces the default label, for example "Returned" for a failed deposit. */
  label?: ReactNode
  /**
   * For the rows of a list. Most of them are where they should be, and that
   * is then said in plain words, so the ones that need a look stand out.
   */
  quiet?: boolean
}

/**
 * Shows where a transfer or order is in its lifecycle. The label carries
 * the meaning; colour and the dot only reinforce it.
 */
export function StatusPill({
  status,
  label,
  quiet = false,
  className,
  ...props
}: StatusPillProps) {
  const config = statusConfig[status]
  if (quiet && status === 'settled') {
    return (
      <span
        data-status={status}
        className={cn(
          'inline-flex h-5 shrink-0 items-center text-caption whitespace-nowrap text-fg-muted',
          className
        )}
        {...props}
      >
        {label ?? config.label}
      </span>
    )
  }

  return (
    <span
      data-status={status}
      className={cn(statusPillVariants({ tone: config.tone }), className)}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 shrink-0 rounded-pill',
          config.dot === 'hollow' ? 'border border-current' : 'bg-current',
          config.dot === 'pulse' && 'motion-safe:animate-pulse'
        )}
      />
      {label ?? config.label}
    </span>
  )
}
