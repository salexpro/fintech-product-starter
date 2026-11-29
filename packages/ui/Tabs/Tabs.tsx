'use client'

import type { ComponentProps } from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const Tabs = TabsPrimitive.Root

export const tabsListVariants = cva('group/tabs inline-flex items-center', {
  variants: {
    variant: {
      segmented: 'gap-1 rounded-control bg-surface-muted p-1',
      underline: 'w-full gap-4 border-b border-border',
    },
  },
  defaultVariants: {
    variant: 'segmented',
  },
})

export interface TabsListProps
  extends
    ComponentProps<typeof TabsPrimitive.List>,
    VariantProps<typeof tabsListVariants> {}

export function TabsList({ className, variant, ...props }: TabsListProps) {
  return (
    <TabsPrimitive.List
      data-variant={variant ?? 'segmented'}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-2 text-label whitespace-nowrap text-fg-muted',
        'transition-colors duration-(--duration-fast) ease-standard outline-none hover:text-fg',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4',
        // Segmented: a raised pill on the active tab
        'group-data-[variant=segmented]/tabs:h-8 group-data-[variant=segmented]/tabs:rounded-[calc(var(--radius-control)-0.25rem)] group-data-[variant=segmented]/tabs:px-3',
        'group-data-[variant=segmented]/tabs:data-[state=active]:bg-surface group-data-[variant=segmented]/tabs:data-[state=active]:text-fg group-data-[variant=segmented]/tabs:data-[state=active]:shadow-card',
        // Underline: a bar under the active tab
        'group-data-[variant=underline]/tabs:-mb-px group-data-[variant=underline]/tabs:border-b-2 group-data-[variant=underline]/tabs:border-transparent group-data-[variant=underline]/tabs:pb-2.5',
        'group-data-[variant=underline]/tabs:data-[state=active]:border-brand group-data-[variant=underline]/tabs:data-[state=active]:text-fg',
        className
      )}
      {...props}
    />
  )
}

export function TabsContent({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn(
        'mt-4 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
      {...props}
    />
  )
}
