'use client'

import { usePathname } from 'next/navigation'
import { useRef } from 'react'

import { cn, usePickedBox } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

import { isCurrentLink, type ShellLink } from './shell-link'

const LINKS = { every: 'a', picked: 'a[aria-current=page]' }

/** Behind the link of the page that is open. High contrast shows the outline. */
const mark = 'bg-surface-muted outline-2 -outline-offset-2 outline-transparent'

/** The links of a shell. The mark of the open page slides to the next one. */
export function ShellNav({
  links,
  className,
}: {
  links: readonly ShellLink[]
  className?: string
}) {
  const pathname = usePathname()
  const list = useRef<HTMLElement>(null)
  const box = usePickedBox(list, LINKS)

  return (
    <nav
      ref={list}
      aria-label="Main"
      className={cn(
        'relative isolate -mx-1 flex flex-wrap items-center gap-1 px-1',
        className
      )}
    >
      {links.map((link) => {
        const current = isCurrentLink(pathname, link)
        return (
          <Link
            inMenu
            key={link.href}
            href={link.href}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 items-center rounded-control px-3 text-body-sm font-medium whitespace-nowrap outline-none',
              'transition-colors duration-(--duration-fast) ease-standard',
              'focus-visible:ring-2 focus-visible:ring-ring',
              current
                ? // Its own mark until the places are measured, as in the HTML
                  cn('text-fg', !box && mark)
                : // Its words alone: a second box would look like a second mark
                  'text-fg-muted hover:text-fg'
            )}
          >
            {link.label}
          </Link>
        )
      })}
      {box && (
        <span
          aria-hidden
          data-slot="open-page"
          className={cn(
            'pointer-events-none absolute top-0 left-0 -z-10 rounded-control',
            'transition-[translate,width] duration-(--duration-base) ease-standard motion-reduce:transition-none',
            mark
          )}
          style={{
            width: box.width,
            height: box.height,
            translate: `${box.x}px ${box.y}px`,
          }}
        />
      )}
    </nav>
  )
}
