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
          'border border-border-strong bg-surface text-fg hover:bg-surface-hover disabled:border-border disabled:text-fg-disabled',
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
   *
   * With `asChild` there is no spinner, and the child keeps its own
   * content. It still gets aria-busy and aria-disabled, the Button's
   * onClick is not called, and the click's default action (following a
   * link, for example) is prevented.
   */
  loading?: boolean
  /**
   * Render the child element (a link, for example) with button styles.
   * The Button's onClick and loading apply to it. Pass onClick to the
   * Button, not to the child: a handler on the child runs first, so
   * loading cannot hold it back.
   */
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
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      event.preventDefault()
      return
    }
    onClick?.(event)
  }

  // The same state on a button and on a child rendered with asChild
  const state = {
    className: cn(buttonVariants({ variant, size, fullWidth }), className),
    'aria-busy': loading || undefined,
    'aria-disabled': loading || props['aria-disabled'],
    onClick: handleClick,
  }

  if (asChild) {
    // Slot takes a single child, so there is no room for the spinner
    return (
      <Slot {...props} {...state}>
        {children}
      </Slot>
    )
  }

  return (
    <button {...props} {...state} type={type}>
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
