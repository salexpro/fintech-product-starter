'use client'

import { useMemo, useRef, type ComponentProps } from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'
import { LastHeight } from '../lib/kept-height'
import { mergeRefs } from '../lib/merge-refs'
import { raised } from '../lib/raised'
import { usePickedBox } from '../lib/use-picked-box'

/** The tabs and their panels. A panel that loads is as high as the last one. */
export function Tabs(props: ComponentProps<typeof TabsPrimitive.Root>) {
  const lastHeight = useRef(0)
  return (
    <LastHeight value={lastHeight}>
      <TabsPrimitive.Root {...props} />
    </LastHeight>
  )
}

export const tabsListVariants = cva(
  'group/tabs relative isolate inline-flex items-center',
  {
    variants: {
      variant: {
        segmented: 'gap-1 rounded-control bg-surface-muted p-1',
        underline: 'w-full gap-4 border-b border-border',
      },
    },
    defaultVariants: {
      variant: 'segmented',
    },
  }
)

/** What the indicator follows. */
const TABS = {
  every: '[role="tab"]',
  picked: '[role="tab"][data-state="active"]',
}

/**
 * There is no asChild. The list renders its tabs and the sliding
 * indicator, and Radix's asChild takes exactly one child.
 */
export interface TabsListProps
  extends
    Omit<ComponentProps<typeof TabsPrimitive.List>, 'asChild'>,
    VariantProps<typeof tabsListVariants> {}

export function TabsList({
  className,
  variant,
  children,
  ref,
  ...props
}: TabsListProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const mergedRef = useMemo(() => mergeRefs(listRef, ref), [ref])
  const box = usePickedBox(listRef, TABS)
  const shape = variant ?? 'segmented'

  return (
    <TabsPrimitive.List
      ref={mergedRef}
      data-variant={shape}
      // "static" until the tabs are measured: each tab then draws its own
      // active state, so server-rendered tabs look right before the
      // indicator exists
      data-indicator={box ? 'sliding' : 'static'}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    >
      {children}
      {/* Mounted already in place, so it never slides in from the corner */}
      {box && (
        <span
          aria-hidden="true"
          data-slot="tabs-indicator"
          className={cn(
            'pointer-events-none absolute top-0 left-0 -z-10',
            'transition-[translate,width,height] duration-(--duration-base) ease-standard motion-reduce:transition-none',
            shape === 'segmented' && [
              'rounded-[calc(var(--radius-control)-0.25rem)]',
              raised,
            ],
            shape === 'underline' && 'border-b-2 border-brand'
          )}
          style={{
            width: box.width,
            height: box.height,
            translate: `${box.x}px ${box.y}px`,
          }}
        />
      )}
    </TabsPrimitive.List>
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
        'transition-colors duration-(--duration-fast) ease-standard outline-none hover:text-fg data-[state=active]:text-fg',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4',
        // Segmented: a raised pill behind the active tab
        'group-data-[variant=segmented]/tabs:h-8 group-data-[variant=segmented]/tabs:rounded-[calc(var(--radius-control)-0.25rem)] group-data-[variant=segmented]/tabs:px-3',
        // Underline: a bar under the active tab
        'group-data-[variant=underline]/tabs:-mb-px group-data-[variant=underline]/tabs:border-b-2 group-data-[variant=underline]/tabs:border-transparent group-data-[variant=underline]/tabs:pb-2',
        // The list's indicator draws the pill and the bar. Until it is
        // measured, the active tab draws them itself.
        'group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:bg-surface group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:shadow-card dark:group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:bg-surface-hover dark:group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:shadow-none',
        'group-data-[indicator=static]/tabs:group-data-[variant=underline]/tabs:data-[state=active]:border-brand',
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
