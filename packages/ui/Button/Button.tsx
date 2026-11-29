'use client'

import type { ComponentProps, MouseEvent } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'
import { LoadingSpinner } from '../LoadingSpinner'

export const buttonVariants = cva(
  [
    'relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap',
    'transition-[background-color,box-shadow,color] duration-(--duration-fast) ease-standard',
    'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-not-allowed',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        primary: 'bg-brand text-fg-on-brand hover:bg-brand-hover',
        secondary:
          'bg-brand-subtle text-brand-fg hover:shadow-[inset_0_0_0_100vmax_var(--color-surface-hover)]',
        outline:
          'border border-border-strong bg-surface text-fg hover:bg-surface-hover',
        ghost: 'text-fg hover:bg-surface-hover',
        danger: 'bg-danger-100 text-fg-on-danger hover:bg-danger-100/90',
        link: 'h-auto! px-0! text-brand-fg underline-offset-4 hover:underline',
      },
      size: {
        sm: 'h-8 px-3 text-body-sm [&_svg]:size-4',
        md: 'h-10 px-4 text-body-sm [&_svg]:size-4',
        lg: 'h-12 px-6 text-body [&_svg]:size-5',
      },
      fullWidth: {
        true: 'w-full',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  }
)

export interface ButtonProps
  extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  /**
   * Shows a spinner, keeps the button's width and ignores clicks. Use it
   * while a request is in flight so a second click cannot submit twice.
   * The button stays focusable and keeps its accessible name.
   */
  loading?: boolean
  /** Render the child element (a link, for example) with button styles. */
  asChild?: boolean
}

export function Button({
  className,
  variant,
  size,
  fullWidth,
  loading = false,
  asChild = false,
  type = 'button',
  onClick,
  children,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size, fullWidth }), className)

  if (asChild) {
    return (
      <Slot className={classes} {...props}>
        {children}
      </Slot>
    )
  }

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      event.preventDefault()
      return
    }
    onClick?.(event)
  }

  return (
    <button
      {...props}
      type={type}
      className={classes}
      aria-busy={loading || undefined}
      aria-disabled={loading || props['aria-disabled']}
      onClick={handleClick}
    >
      <span
        className={cn(
          'inline-flex items-center gap-[inherit]',
          loading && 'opacity-0'
        )}
      >
        {children}
      </span>
      {loading && (
        <span className="absolute inset-0 flex items-center justify-center">
          <LoadingSpinner size="sm" label={null} />
        </span>
      )}
    </button>
  )
}
