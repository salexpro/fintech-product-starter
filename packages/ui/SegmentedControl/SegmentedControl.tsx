'use client'

import { useMemo, useRef, type ComponentProps, type ReactNode } from 'react'
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group'

import { cn } from '../lib/cn'
import { mergeRefs } from '../lib/merge-refs'
import { raised } from '../lib/raised'
import { usePickedBox } from '../lib/use-picked-box'

/** What the indicator follows. */
const CHOICES = {
  every: '[role="radio"]',
  picked: '[role="radio"][data-state="checked"]',
}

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
 * keys move between the choices, and the raised part slides to the picked
 * one, as it does in Tabs.
 */
export function SegmentedControl<Value extends string>({
  value,
  onValueChange,
  options,
  className,
  ref,
  ...props
}: SegmentedControlProps<Value>) {
  const listRef = useRef<HTMLDivElement>(null)
  const mergedRef = useMemo(() => mergeRefs(listRef, ref), [ref])
  const box = usePickedBox(listRef, CHOICES)

  return (
    <RadioGroupPrimitive.Root
      ref={mergedRef}
      value={value}
      onValueChange={(next) => onValueChange(next as Value)}
      orientation="horizontal"
      className={cn(
        'relative isolate inline-flex items-center gap-1 rounded-control bg-surface-muted p-1',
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
            'h-6 min-w-10 flex-1 cursor-pointer rounded-[calc(var(--radius-control)-0.25rem)] px-3 text-caption font-medium whitespace-nowrap text-fg-muted',
            'transition-colors duration-(--duration-fast) ease-standard outline-none hover:text-fg',
            'focus-visible:ring-2 focus-visible:ring-ring',
            'data-[state=checked]:text-fg',
            // Until the choices are measured, the picked one is raised by
            // itself, so the server's page looks right from the start
            !box && option.value === value && raised,
            'closed:cursor-not-allowed closed:opacity-50'
          )}
        >
          {option.label}
        </RadioGroupPrimitive.Item>
      ))}
      {/* Mounted already in place, so it never slides in from the corner */}
      {box && (
        <span
          aria-hidden="true"
          data-slot="segmented-indicator"
          className={cn(
            'pointer-events-none absolute top-0 left-0 -z-10 rounded-[calc(var(--radius-control)-0.25rem)]',
            'transition-[translate,width,height] duration-(--duration-base) ease-standard motion-reduce:transition-none',
            raised
          )}
          style={{
            width: box.width,
            height: box.height,
            translate: `${box.x}px ${box.y}px`,
          }}
        />
      )}
    </RadioGroupPrimitive.Root>
  )
}
