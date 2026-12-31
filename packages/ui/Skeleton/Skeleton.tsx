import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const skeletonVariants = cva(
  'block animate-placeholder bg-surface-muted motion-reduce:animate-appear-late',
  {
    variants: {
      shape: {
        text: 'h-4 w-full rounded-[0.25rem]',
        block: 'rounded-control',
        circle: 'rounded-pill',
      },
    },
    defaultVariants: {
      shape: 'block',
    },
  }
)

export interface SkeletonProps
  extends ComponentProps<'span'>, VariantProps<typeof skeletonVariants> {}

/**
 * A placeholder in the shape of content that is loading. Size it like the
 * real content so nothing moves when it arrives. It takes a moment to show,
 * so content that comes quickly has no flash of grey before it. Hidden from
 * screen readers: announce loading on the container (ContentState does).
 */
export function Skeleton({ className, shape, ...props }: SkeletonProps) {
  return (
    <span
      aria-hidden
      className={cn(skeletonVariants({ shape }), className)}
      {...props}
    />
  )
}
