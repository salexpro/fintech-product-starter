import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const badgeVariants = cva(
  'inline-flex shrink-0 items-center gap-1 rounded-pill font-medium whitespace-nowrap [&_svg]:size-3.5',
  {
    variants: {
      tone: {
        neutral: 'bg-surface-muted text-fg-muted',
        brand: 'bg-brand-subtle text-brand-fg',
        accent: 'bg-accent-subtle text-accent-fg',
        success: 'bg-success-10 text-success-100',
        warning: 'bg-warning-10 text-warning-100',
        danger: 'bg-danger-10 text-danger-100',
        info: 'bg-info-10 text-info-100',
        outline: 'border border-border text-fg-muted',
      },
      size: {
        sm: 'h-5 px-2 text-caption',
        md: 'h-6 px-2.5 text-caption',
      },
    },
    defaultVariants: {
      tone: 'neutral',
      size: 'md',
    },
  }
)

export interface BadgeProps
  extends ComponentProps<'span'>, VariantProps<typeof badgeVariants> {}

/** A short label or count. For transfer and order states, use StatusPill. */
export function Badge({ className, tone, size, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone, size }), className)} {...props} />
  )
}
