'use client'

import type { ComponentProps, ReactNode } from 'react'
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group'

import { cn } from '../lib/cn'

/**
 * One choice. A label too short to make sense when it is heard has a `name`
 * as well, and the two are read out together: "1W, 1 week". Somebody who
 * speaks to the computer says what is written, so it has to be in the name
 * (WCAG 2.5.3).
 */
type SegmentedOption<Value extends string> =
  | { value: Value; label: string; name: string }
  | { value: Value; label: ReactNode; name?: undefined }

export interface SegmentedControlProps<Value extends string> extends Omit<
  ComponentProps<typeof RadioGroupPrimitive.Root>,
  'value' | 'defaultValue' | 'onValueChange' | 'children' | 'asChild'
> {
  /** What the choice is about, for a screen reader. */
  'aria-label': string
  value: Value
  onValueChange: (value: Value) => void
  options: readonly SegmentedOption<Value>[]
}

/**
 * A few short choices in a row, one of them picked: how far back a chart
 * goes, one of two views of a list. It is a radio group, since a choice
 * has no panel of its own to show. For views that do, use Tabs. The arrow
 * keys move between the choices.
 */
export function SegmentedControl<Value extends string>({
  value,
  onValueChange,
  options,
  className,
  ...props
}: SegmentedControlProps<Value>) {
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={(next) => onValueChange(next as Value)}
      orientation="horizontal"
      className={cn(
        'inline-flex items-center gap-0.5 rounded-control bg-surface-muted p-0.5',
        className
      )}
      {...props}
    >
      {options.map((option) => (
        <RadioGroupPrimitive.Item
          key={option.value}
          value={option.value}
          aria-label={option.name && `${option.label}, ${option.name}`}
          className={cn(
            'h-7 min-w-10 flex-1 cursor-pointer rounded-[calc(var(--radius-control)-0.125rem)] px-2.5 text-caption font-medium whitespace-nowrap text-fg-muted',
            'transition-colors duration-(--duration-fast) ease-standard outline-none hover:text-fg',
            'focus-visible:ring-2 focus-visible:ring-ring',
            // Raised in both themes: in the dark one that is lighter
            'data-[state=checked]:bg-surface data-[state=checked]:text-fg data-[state=checked]:shadow-card dark:data-[state=checked]:bg-surface-hover',
            'disabled:cursor-not-allowed disabled:opacity-50'
          )}
        >
          {option.label}
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  )
}
