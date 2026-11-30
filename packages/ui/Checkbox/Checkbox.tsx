'use client'

import { useId, type ComponentProps, type ReactNode } from 'react'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { Check, Minus } from 'lucide-react'

import { cn } from '../lib/cn'

export interface CheckboxProps extends ComponentProps<
  typeof CheckboxPrimitive.Root
> {
  /** Visible label. Without one, pass aria-label. */
  label?: ReactNode
  /**
   * Smaller text under the label. Shown only with a label. It describes
   * the checkbox, after any aria-describedby of the caller's own.
   */
  description?: ReactNode
}

export function Checkbox({
  label,
  description,
  id,
  className,
  'aria-describedby': describedBy,
  ...props
}: CheckboxProps) {
  const generatedId = useId()
  const checkboxId = id ?? generatedId
  // Only when the description is shown, so the id always points at it
  const descriptionId =
    label && description ? `${checkboxId}-description` : undefined

  const box = (
    <CheckboxPrimitive.Root
      id={checkboxId}
      aria-describedby={
        [describedBy, descriptionId].filter(Boolean).join(' ') || undefined
      }
      className={cn(
        'mt-0.5 grid size-4.5 shrink-0 cursor-pointer place-items-center rounded-[0.3125rem] border border-border-strong bg-surface text-fg-on-brand',
        'transition-colors duration-(--duration-fast) ease-standard',
        'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'data-[state=checked]:border-brand data-[state=checked]:bg-brand data-[state=indeterminate]:border-brand data-[state=indeterminate]:bg-brand',
        'disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger-100',
        !label && className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="group">
        <Check
          aria-hidden
          strokeWidth={3}
          className="size-3.5 group-data-[state=indeterminate]:hidden"
        />
        <Minus
          aria-hidden
          strokeWidth={3}
          className="hidden size-3.5 group-data-[state=indeterminate]:block"
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )

  if (!label) return box

  // The label is not a sibling of the box, so it cannot use peer-*.
  // The wrapper is a named group that knows when the box is disabled.
  return (
    <div className={cn('group/checkbox flex items-start gap-2.5', className)}>
      {box}
      <div className="flex flex-col gap-0.5">
        <label
          htmlFor={checkboxId}
          className="cursor-pointer text-body-sm text-fg group-has-disabled/checkbox:cursor-not-allowed group-has-disabled/checkbox:text-fg-disabled"
        >
          {label}
        </label>
        {description && (
          <p id={descriptionId} className="text-caption text-fg-subtle">
            {description}
          </p>
        )}
      </div>
    </div>
  )
}
