'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { cn } from '@acme/ui'

import { isCurrentLink, type ShellLink } from './shell-link'

/** The links of a shell, with the current page marked. */
export function ShellNav({
  links,
  className,
}: {
  links: readonly ShellLink[]
  className?: string
}) {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Main"
      className={cn(
        '-mx-1 flex flex-wrap items-center gap-1 px-1 py-0.5',
        className
      )}
    >
      {links.map((link) => {
        const current = isCurrentLink(pathname, link)
        return (
          <Link
            key={link.href}
            href={link.href}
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
            {link.label}
          </Link>
        )
      })}
    </nav>
  )
}
