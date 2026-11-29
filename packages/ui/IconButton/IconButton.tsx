'use client'

import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { buttonVariants } from '../Button'
import { cn } from '../lib/cn'
import { LoadingSpinner } from '../LoadingSpinner'

export const iconButtonVariants = cva('px-0', {
  variants: {
    size: {
      sm: 'size-8 [&_svg]:size-4',
      md: 'size-10 [&_svg]:size-5',
      lg: 'size-12 [&_svg]:size-5',
    },
    shape: {
      square: '',
      circle: 'rounded-pill',
    },
  },
  defaultVariants: {
    size: 'md',
    shape: 'square',
  },
})

type ButtonVariant = Exclude<
  VariantProps<typeof buttonVariants>['variant'],
  'link' | null | undefined
>

export interface IconButtonProps
  extends
    Omit<ComponentProps<'button'>, 'aria-label'>,
    VariantProps<typeof iconButtonVariants> {
  /** Required: an icon-only button has no visible text to name it. */
  'aria-label': string
  variant?: ButtonVariant
  loading?: boolean
}

export function IconButton({
  className,
  variant = 'ghost',
  size,
  shape,
  loading = false,
  type = 'button',
  onClick,
  children,
  ...props
}: IconButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={cn(
        buttonVariants({ variant }),
        iconButtonVariants({ size, shape }),
        className
      )}
      aria-busy={loading || undefined}
      aria-disabled={loading || props['aria-disabled']}
      onClick={(event) => {
        if (loading) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
    >
      {loading ? <LoadingSpinner size="sm" label={null} /> : children}
    </button>
  )
}
