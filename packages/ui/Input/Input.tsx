'use client'

import type { ComponentProps, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { useFieldControl } from '../Field'
import { cn } from '../lib/cn'

export const inputVariants = cva(
  [
    'flex w-full items-center gap-2 rounded-control border border-border-strong bg-surface text-fg',
    'transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard',
    'focus-within:border-brand focus-within:ring-3 focus-within:ring-ring/25',
    '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-subtle',
  ],
  {
    variants: {
      size: {
        sm: 'h-8 px-2.5 text-body-sm',
        md: 'h-10 px-3 text-body-sm',
        lg: 'h-12 px-4 text-body',
      },
      invalid: {
        true: 'border-danger-100 focus-within:border-danger-100 focus-within:ring-danger-100/25',
      },
      disabled: {
        true: 'cursor-not-allowed bg-surface-muted text-fg-disabled',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

export interface InputProps
  extends
    Omit<ComponentProps<'input'>, 'size'>,
    Omit<VariantProps<typeof inputVariants>, 'invalid' | 'disabled'> {
  /** Content before the value: an icon or a prefix such as a currency. */
  leading?: ReactNode
  /** Content after the value: an icon, a unit or a button. */
  trailing?: ReactNode
  /** Classes for the outer box. className goes to the input element. */
  wrapperClassName?: string
}

export function Input({
  size,
  leading,
  trailing,
  className,
  wrapperClassName,
  ...rest
}: InputProps) {
  const props = useFieldControl(rest)
  const invalid =
    props['aria-invalid'] === true || props['aria-invalid'] === 'true'

  return (
    <div
      className={cn(
        inputVariants({ size, invalid, disabled: props.disabled }),
        wrapperClassName
      )}
    >
      {leading}
      <input
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed',
          className
        )}
        {...props}
      />
      {trailing}
    </div>
  )
}
