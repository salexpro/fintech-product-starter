'use client'

import {
  ArrowDownUp,
  ChartLine,
  Ellipsis,
  House,
  Repeat,
  type LucideIcon,
} from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { cn } from '@acme/ui'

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

/**
 * The main places of the app at the bottom of a phone, under the thumb.
 * It takes the place of the links in the header, which a wide screen has
 * instead, and stays clear of the bar a phone draws there itself.
 */
export function TabBar({ tabs }: { tabs: readonly ShellTab[] }) {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Main"
      className="sticky bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="mx-auto grid h-14 max-w-lg auto-cols-fr grid-flow-col">
        {tabs.map((tab) => {
          const Icon = ICONS[tab.icon]
          const current = isCurrentLink(pathname, tab)
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'flex h-full flex-col items-center justify-center gap-0.5 text-[0.6875rem] leading-4 font-medium outline-none',
                  'transition-colors duration-(--duration-fast) ease-standard',
                  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                  current ? 'text-brand-fg' : 'text-fg-muted hover:text-fg'
                )}
              >
                <Icon aria-hidden className="size-5.5" />
                {tab.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
