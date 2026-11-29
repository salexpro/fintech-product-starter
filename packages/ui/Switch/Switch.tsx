'use client'

import { useId, type ComponentProps, type ReactNode } from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'

import { cn } from '../lib/cn'

export interface SwitchProps extends ComponentProps<
  typeof SwitchPrimitive.Root
> {
  /** Visible label, shown before the switch. Without one, pass aria-label. */
  label?: ReactNode
  description?: ReactNode
}

export function Switch({
  label,
  description,
  id,
  className,
  ...props
}: SwitchProps) {
  const generatedId = useId()
  const switchId = id ?? generatedId
  const descriptionId = description ? `${switchId}-description` : undefined

  const control = (
    <SwitchPrimitive.Root
      id={switchId}
      aria-describedby={descriptionId}
      className={cn(
        'peer inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-pill border-2 border-transparent bg-border-strong',
        'transition-colors duration-(--duration-fast) ease-standard',
        'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-brand',
        !label && className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-5 rounded-pill bg-white shadow-card transition-transform duration-(--duration-fast) ease-standard data-[state=checked]:translate-x-4" />
    </SwitchPrimitive.Root>
  )

  if (!label) return control

  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="flex flex-col gap-0.5">
        <label
          htmlFor={switchId}
          className="cursor-pointer text-body-sm text-fg"
        >
          {label}
        </label>
        {description && (
          <p id={descriptionId} className="text-caption text-fg-subtle">
            {description}
          </p>
        )}
      </div>
      {control}
    </div>
  )
}
