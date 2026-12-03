import Link from 'next/link'
import type { ReactNode } from 'react'

import { Avatar, Badge, cn } from '@acme/ui'
import { DemoAuthenticator } from '~components/demo/DemoAuthenticator'
import AcmeMark from '~icons/acme-mark.svg'
import { DEMO_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

import { ShellNav, type ShellLink } from './ShellNav'
import { SignOutButton } from './SignOutButton'

export interface ShellProps {
  /** Where the brand links to: the start of this area. */
  home: string
  /** A word next to the brand that says which area this is. */
  area?: string
  links: readonly ShellLink[]
  user: { name: string; email: string }
  /**
   * A navigation of the area's own, such as the console's screens. It
   * sits beside the page on a wide screen and above it on a phone, and
   * the skip link jumps past it.
   */
  sidebar?: ReactNode
  children: ReactNode
}

/**
 * The frame around the signed-in areas: a bar with the brand, the
 * area's links and the person, and the page under it. In demo mode a
 * demo person with an authenticator app also finds its code at the
 * bottom (DemoAuthenticator).
 */
export function Shell({
  home,
  area,
  links,
  user,
  sidebar,
  children,
}: ShellProps) {
  return (
    <div className="flex min-h-frame flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-body-sm focus:shadow-raised"
      >
        Skip to the content
      </a>
      <header className="border-b border-border bg-surface">
        {/* On a phone the links move to a row of their own */}
        <div
          className={cn(
            'mx-auto flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 sm:gap-x-6 sm:px-6',
            sidebar ? 'max-w-7xl' : 'max-w-5xl'
          )}
        >
          <Link
            href={home}
            className="flex shrink-0 items-center gap-2 rounded-control text-h4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <AcmeMark
              width={24}
              height={24}
              className="text-brand"
              aria-hidden
            />
            {siteConfig.brand}
            {area && <Badge tone="accent">{area}</Badge>}
          </Link>
          <div className="order-last w-full sm:order-none sm:w-auto">
            <ShellNav links={links} />
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden items-center gap-2 text-body-sm text-fg-muted md:flex">
              <Avatar name={user.name} size="sm" aria-hidden />
              <span className="max-w-40 truncate" title={user.email}>
                {user.name}
              </span>
            </span>
            <SignOutButton to={demoMode() ? DEMO_PATH : undefined} />
          </div>
        </div>
      </header>
      {sidebar ? (
        <div className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-10 lg:py-8">
          <div className="mb-6 lg:mb-0">{sidebar}</div>
          <main id="main" className="min-w-0">
            {children}
          </main>
        </div>
      ) : (
        <main
          id="main"
          className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6"
        >
          {children}
        </main>
      )}
      <DemoAuthenticator />
    </div>
  )
}
