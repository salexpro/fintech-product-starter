'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { cn } from '@acme/ui'

export interface ShellLink {
  href: string
  label: string
  /** Mark it for this path only, not for the pages under it. */
  exact?: boolean
}

/** The links of a shell, with the current page marked. */
export function ShellNav({ links }: { links: readonly ShellLink[] }) {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Main"
      className="-mx-1 flex items-center gap-1 overflow-x-auto px-1 py-0.5"
    >
      {links.map(({ href, label, exact }) => {
        const current = exact
          ? pathname === href
          : pathname === href || pathname.startsWith(`${href}/`)
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'rounded-control px-3 py-1.5 text-body-sm font-medium whitespace-nowrap outline-none',
              'transition-colors duration-(--duration-fast) ease-standard',
              'focus-visible:ring-2 focus-visible:ring-ring',
              current
                ? 'bg-surface-muted text-fg'
                : 'text-fg-muted hover:bg-surface-hover hover:text-fg'
            )}
          >
            {label}
          </Link>
        )
      })}
    </nav>
  )
}
