'use client'

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'
import { mergeRefs } from '../lib/merge-refs'

export const Tabs = TabsPrimitive.Root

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

/** The active tab's box, in pixels from the list's top left corner. */
interface TabBox {
  x: number
  y: number
  width: number
  height: number
}

function measureActiveTab(list: HTMLElement): TabBox | null {
  const tab = list.querySelector<HTMLElement>(
    '[role="tab"][data-state="active"]'
  )
  // A tab with no width is not laid out yet, for example inside a
  // closed dialog.
  if (!tab || tab.offsetWidth === 0) return null
  return {
    x: tab.offsetLeft,
    y: tab.offsetTop,
    width: tab.offsetWidth,
    height: tab.offsetHeight,
  }
}

function sameBox(a: TabBox | null, b: TabBox | null) {
  if (a === null || b === null) return a === b
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  )
}

/**
 * Follows the active tab's position, so one indicator can slide between
 * tabs. Radix marks the active tab with data-state, and watching that
 * attribute works the same for controlled and uncontrolled tabs.
 */
function useActiveTabBox(listRef: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState<TabBox | null>(null)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    const update = () => {
      const next = measureActiveTab(list)
      setBox((current) => (sameBox(current, next) ? current : next))
    }

    // Tabs move when a label changes, a font loads or the list resizes
    const resizes =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const watchSizes = () => {
      if (!resizes) return
      resizes.observe(list)
      for (const tab of list.querySelectorAll('[role="tab"]')) {
        resizes.observe(tab)
      }
    }

    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) watchSizes()
      update()
    })
    changes.observe(list, {
      attributes: true,
      attributeFilter: ['data-state'],
      childList: true,
      subtree: true,
    })

    watchSizes()
    update()

    return () => {
      changes.disconnect()
      resizes?.disconnect()
    }
  }, [listRef])

  return box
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
  const box = useActiveTabBox(listRef)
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
            shape === 'segmented' &&
              'rounded-[calc(var(--radius-control)-0.25rem)] bg-surface shadow-card',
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
        'group-data-[variant=underline]/tabs:-mb-px group-data-[variant=underline]/tabs:border-b-2 group-data-[variant=underline]/tabs:border-transparent group-data-[variant=underline]/tabs:pb-2.5',
        // The list's indicator draws the pill and the bar. Until it is
        // measured, the active tab draws them itself.
        'group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:bg-surface group-data-[indicator=static]/tabs:group-data-[variant=segmented]/tabs:data-[state=active]:shadow-card',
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
