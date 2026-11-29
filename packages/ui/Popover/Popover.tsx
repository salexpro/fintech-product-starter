'use client'

import type { ComponentProps } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'

import { cn } from '../lib/cn'

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger
export const PopoverAnchor = PopoverPrimitive.Anchor
export const PopoverClose = PopoverPrimitive.Close

/**
 * The floating panel. It is announced as a dialog, so name it: point
 * `aria-labelledby` at its heading, or give it an `aria-label`.
 */
export function PopoverContent({
  className,
  align = 'center',
  sideOffset = 6,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-72 rounded-card border border-border bg-surface p-4 text-body-sm text-fg shadow-overlay outline-none',
          'data-[state=closed]:motion-safe:animate-zoom-out data-[state=open]:motion-safe:animate-zoom-in',
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}
