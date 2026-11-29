'use client'

import { createContext, useContext, useState, type ComponentProps } from 'react'
import * as SelectPrimitive from '@radix-ui/react-select'
import { cva, type VariantProps } from 'class-variance-authority'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'

import { useFieldControl } from '../Field'
import { cn } from '../lib/cn'

const SelectOpenContext = createContext(false)

/**
 * The root of a select. It also tells the trigger whether the list is
 * open, which Radix keeps to itself.
 */
export function Select({
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  ...props
}: ComponentProps<typeof SelectPrimitive.Root>) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen)
  return (
    <SelectOpenContext.Provider value={controlled ?? uncontrolled}>
      <SelectPrimitive.Root
        open={controlled}
        defaultOpen={defaultOpen}
        onOpenChange={(next) => {
          setUncontrolled(next)
          onOpenChange?.(next)
        }}
        {...props}
      />
    </SelectOpenContext.Provider>
  )
}

export const SelectGroup = SelectPrimitive.Group
export const SelectValue = SelectPrimitive.Value

export const selectTriggerVariants = cva(
  [
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-border-strong bg-surface text-left text-fg',
    'transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard',
    'outline-none focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-ring/25',
    'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-fg-disabled',
    'aria-invalid:border-danger-100 data-placeholder:text-fg-subtle',
    '[&>span]:truncate',
  ],
  {
    variants: {
      size: {
        sm: 'h-8 px-2.5 text-body-sm',
        md: 'h-10 px-3 text-body-sm',
        lg: 'h-12 px-4 text-body',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

export interface SelectTriggerProps
  extends
    ComponentProps<typeof SelectPrimitive.Trigger>,
    VariantProps<typeof selectTriggerVariants> {
  required?: boolean
}

export function SelectTrigger({
  className,
  size,
  children,
  ...rest
}: SelectTriggerProps) {
  // A button has no required attribute, so it becomes aria-required
  const { required, ...props } = useFieldControl(rest)
  const open = useContext(SelectOpenContext)
  return (
    <SelectPrimitive.Trigger
      className={cn(selectTriggerVariants({ size }), className)}
      // Only when true. Radix sets aria-required from <Select required>
      // and then spreads these props over it, so even an undefined
      // value would erase its own.
      {...(required ? { 'aria-required': true } : {})}
      {...props}
      // While the list is open, Radix hides the rest of the page from
      // screen readers and keeps the focus in the list. The trigger is
      // part of that hidden page, so it leaves the tab order too: a
      // hidden element must not be one that Tab can land on.
      tabIndex={open ? -1 : props.tabIndex}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-fg-subtle" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

export function SelectContent({
  className,
  children,
  position = 'popper',
  sideOffset = 4,
  ...props
}: ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={sideOffset}
        className={cn(
          'relative z-50 max-h-(--radix-select-content-available-height) min-w-32 overflow-hidden rounded-control border border-border bg-surface text-fg shadow-overlay',
          'data-[state=closed]:motion-safe:animate-zoom-out data-[state=open]:motion-safe:animate-zoom-in',
          position === 'popper' && 'w-(--radix-select-trigger-width)',
          className
        )}
        {...props}
      >
        <SelectPrimitive.ScrollUpButton className="flex h-6 items-center justify-center text-fg-subtle">
          <ChevronUp aria-hidden className="size-4" />
        </SelectPrimitive.ScrollUpButton>
        <SelectPrimitive.Viewport className="p-1">
          {children}
        </SelectPrimitive.Viewport>
        <SelectPrimitive.ScrollDownButton className="flex h-6 items-center justify-center text-fg-subtle">
          <ChevronDown aria-hidden className="size-4" />
        </SelectPrimitive.ScrollDownButton>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'relative flex w-full cursor-pointer items-center rounded-[calc(var(--radius-control)-0.25rem)] py-2 pr-8 pl-2.5 text-body-sm outline-none select-none',
        'data-disabled:pointer-events-none data-disabled:text-fg-disabled data-highlighted:bg-surface-hover',
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2.5 inline-flex items-center text-brand-fg">
        <Check aria-hidden className="size-4" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

export function SelectLabel({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      className={cn('px-2.5 py-1.5 text-caption text-fg-subtle', className)}
      {...props}
    />
  )
}

export function SelectSeparator({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  )
}
