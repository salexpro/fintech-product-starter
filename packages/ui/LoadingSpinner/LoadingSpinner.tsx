import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const loadingSpinnerVariants = cva(
  'inline-block shrink-0 animate-spin motion-reduce:animate-[spin_1.6s_linear_infinite]',
  {
    variants: {
      size: {
        sm: 'size-4',
        md: 'size-5',
        lg: 'size-8',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

export interface LoadingSpinnerProps
  extends
    Omit<ComponentProps<'svg'>, 'children'>,
    VariantProps<typeof loadingSpinnerVariants> {
  /**
   * Announced to screen readers. Pass null when something around the
   * spinner already announces the loading state.
   */
  label?: string | null
}

/** A ring spinner in the current text colour. */
export function LoadingSpinner({
  size,
  label = 'Loading',
  className,
  ...props
}: LoadingSpinnerProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      role={label ? 'status' : undefined}
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
      className={cn(loadingSpinnerVariants({ size }), className)}
      {...props}
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="2.5"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  )
}
