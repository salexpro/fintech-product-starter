'use client'

import { Menu, X } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useId, useState } from 'react'

import { cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

import type { OpsNavGroup } from './ops-nav'

/** Every screen is under the home, so the home is current only by itself. */
const HOME = { href: '/ops', label: 'Overview' }

const isCurrent = (pathname: string, href: string) =>
  pathname === href || (href !== HOME.href && pathname.startsWith(`${href}/`))

/**
 * The console's screens in their groups: a column beside the page on a
 * wide screen, and a menu that opens under its button on a phone. The
 * groups come filtered for the person (opsNavFor), so a link is never a
 * dead end.
 *
 * On a phone the button names the screen that is open, and the menu
 * closes when another screen opens.
 */
export function OpsNav({ groups }: { groups: readonly OpsNavGroup[] }) {
  const pathname = usePathname() ?? ''
  const [open, setOpen] = useState(false)
  const [shownFor, setShownFor] = useState(pathname)
  const listId = useId()

  // A new screen: the menu has done its work
  if (shownFor !== pathname) {
    setShownFor(pathname)
    setOpen(false)
  }

  const current = [HOME, ...groups.flatMap((group) => group.links)].find(
    (link) => isCurrent(pathname, link.href)
  )

  return (
    <nav aria-label="Console" className="lg:sticky lg:top-6">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
        className={cn(
          'flex w-full items-center justify-between gap-3 rounded-control border border-border bg-surface px-3 py-2 text-left text-body-sm font-medium text-fg outline-none lg:hidden',
          'focus-visible:ring-2 focus-visible:ring-ring'
        )}
      >
        <span className="min-w-0 truncate">
          <span className="text-fg-muted">Console: </span>
          {current?.label ?? 'Menu'}
        </span>
        {open ? (
          <X aria-hidden className="size-4 shrink-0" />
        ) : (
          <Menu aria-hidden className="size-4 shrink-0" />
        )}
      </button>
      <div
        id={listId}
        className={cn(
          'mt-2 flex-col gap-4 rounded-control border border-border bg-surface p-3 lg:mt-0 lg:flex lg:border-0 lg:bg-transparent lg:p-0',
          open ? 'flex' : 'hidden'
        )}
      >
        <NavLink {...HOME} pathname={pathname} />
        {groups.map((group) => (
          <NavGroup key={group.label} group={group} pathname={pathname} />
        ))}
      </div>
    </nav>
  )
}

function NavGroup({
  group,
  pathname,
}: {
  group: OpsNavGroup
  pathname: string
}) {
  const labelId = useId()
  return (
    <div className="flex flex-col gap-1">
      <p
        id={labelId}
        className="px-3 text-caption font-medium tracking-wide text-fg-subtle uppercase"
      >
        {group.label}
      </p>
      <ul aria-labelledby={labelId} className="flex flex-col gap-1 lg:gap-0">
        {group.links.map(({ href, label }) => (
          <li key={href}>
            <NavLink href={href} label={label} pathname={pathname} inGroup />
          </li>
        ))}
      </ul>
    </div>
  )
}

function NavLink({
  href,
  label,
  pathname,
  inGroup = false,
}: {
  href: string
  label: string
  pathname: string
  /** Stands further in than the name of its group, one level down. */
  inGroup?: boolean
}) {
  const here = isCurrent(pathname, href)
  return (
    <Link
      inMenu
      href={href}
      aria-current={here ? 'page' : undefined}
      className={cn(
        // Low enough for every screen of the console to be in sight
        'block rounded-control py-2 pr-3 text-body-sm font-medium outline-none lg:py-1',
        inGroup ? 'pl-6' : 'pl-3',
        'transition-colors duration-(--duration-fast) ease-standard',
        'focus-visible:ring-2 focus-visible:ring-ring',
        here
          ? 'bg-surface-muted text-fg'
          : 'text-fg-muted hover:bg-surface-hover hover:text-fg'
      )}
    >
      {label}
    </Link>
  )
}
