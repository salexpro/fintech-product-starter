'use client'

import {
  ArrowDownUp,
  ChartLine,
  Ellipsis,
  House,
  Repeat,
  type LucideIcon,
} from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useRef } from 'react'

import { cn, usePickedBox } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

import { isCurrentLink, type ShellLink } from './shell-link'

/** The icons there are, by name: a server component cannot pass one. */
const ICONS = {
  home: House,
  transfers: ArrowDownUp,
  trade: ChartLine,
  convert: Repeat,
  more: Ellipsis,
} as const satisfies Record<string, LucideIcon>

export interface ShellTab extends ShellLink {
  icon: keyof typeof ICONS
}

const TABS = { every: 'a', picked: 'a[aria-current=page]' }

/** Over the open tab, so it does not differ by colour alone. */
const line = 'absolute -top-px h-0.5 bg-brand forced-colors:bg-[CanvasText]'

/**
 * The main places of the app at the bottom of a phone, under the thumb.
 * It takes the place of the links in the header, which a wide screen has
 * instead, and stays clear of the bar a phone draws there itself.
 */
export function TabBar({ tabs }: { tabs: readonly ShellTab[] }) {
  const pathname = usePathname()
  const list = useRef<HTMLUListElement>(null)
  const box = usePickedBox(list, TABS)

  return (
    <nav
      aria-label="Main"
      className="sticky bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul
        ref={list}
        className="relative mx-auto grid h-14 max-w-lg auto-cols-fr grid-flow-col"
      >
        {tabs.map((tab) => {
          const Icon = ICONS[tab.icon]
          const current = isCurrentLink(pathname, tab)
          return (
            <li key={tab.href}>
              <Link
                inMenu
                href={tab.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'relative flex h-full flex-col items-center justify-center gap-1 text-[0.6875rem] leading-4 font-medium outline-none',
                  'transition-colors duration-(--duration-fast) ease-standard',
                  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                  current ? 'text-brand-fg' : 'text-fg-muted hover:text-fg'
                )}
              >
                {/* Until the places are measured, as in the HTML */}
                {current && !box && (
                  <span aria-hidden className={cn(line, 'inset-x-4')} />
                )}
                <Icon aria-hidden className="size-5" />
                {tab.label}
              </Link>
            </li>
          )
        })}
        {box && (
          <li
            aria-hidden
            data-slot="open-tab"
            className={cn(
              'pointer-events-none left-4 transition-[translate,width] duration-(--duration-base) ease-standard motion-reduce:transition-none',
              line
            )}
            style={{ width: box.width - 32, translate: `${box.x}px` }}
          />
        )}
      </ul>
    </nav>
  )
}
