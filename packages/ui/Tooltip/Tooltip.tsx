'use client'

import type { ComponentProps, ReactNode } from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'

import { cn } from '../lib/cn'

/** Mount once near the root, so tooltips share their open delay. */
export function TooltipProvider({
  delayDuration = 300,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />
}

export const TooltipRoot = TooltipPrimitive.Root
export const TooltipTrigger = TooltipPrimitive.Trigger

export function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          'z-50 max-w-64 rounded-control bg-surface-inverse px-2.5 py-1.5 text-caption text-fg-inverse shadow-raised',
          'data-[state=closed]:motion-safe:animate-fade-out data-[state=delayed-open]:motion-safe:animate-fade-in',
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="fill-surface-inverse" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export interface TooltipProps extends Omit<
  ComponentProps<typeof TooltipPrimitive.Root>,
  'children'
> {
  /** What the tooltip says. Keep it short; it is a hint, not the only label. */
  content: ReactNode
  /** The element that shows the tooltip. It must be focusable. */
  children: ReactNode
  side?: ComponentProps<typeof TooltipPrimitive.Content>['side']
}

/** A short hint on hover and focus. Includes its own provider. */
export function Tooltip({ content, children, side, ...props }: TooltipProps) {
  return (
    <TooltipProvider>
      <TooltipRoot {...props}>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side}>{content}</TooltipContent>
      </TooltipRoot>
    </TooltipProvider>
  )
}
