import type { ReactNode } from 'react'

import { Avatar, Badge, cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import AcmeMark from '~icons/acme-mark.svg'
import { DEMO_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

import type { ShellLink } from './shell-link'
import { ShellNav } from './ShellNav'
import { SignOutButton } from './SignOutButton'
import { TabBar, type ShellTab } from './TabBar'

export interface ShellProps {
  /** Where the brand links to: the start of this area. */
  home: string
  /** A word next to the brand that says which area this is. */
  area?: string
  links: readonly ShellLink[]
  /**
   * The places of this area as tabs at the bottom of a phone. The links
   * and the sign-out button are then only in the bar of a wide screen,
   * so give the last tab the rest (see /app/more).
   */
  tabs?: readonly ShellTab[]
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
 * The frame around the signed-in areas: a bar with the brand, the area's
 * links and the person, and the page under it. An area with `tabs` has
 * them at the bottom of a phone instead of its links at the top.
 */
export function Shell({
  home,
  area,
  links,
  tabs,
  user,
  sidebar,
  children,
}: ShellProps) {
  return (
    <div className="flex min-h-frame flex-col">
      <header className="border-b border-border bg-surface">
        {/* Without tabs, the links move to a row of their own on a phone */}
        <div
          className={cn(
            'mx-auto flex min-h-14 items-center gap-x-4 gap-y-1 px-4 py-2 sm:gap-x-6 sm:px-6',
            sidebar ? 'max-w-7xl' : 'max-w-5xl',
            !tabs && 'flex-wrap'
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
          {tabs ? (
            <ShellNav links={links} className="max-md:hidden" />
          ) : (
            // The words of the first link start where the page does
            <div className="order-last -ml-3 w-full sm:order-none sm:ml-0 sm:w-auto">
              <ShellNav links={links} />
            </div>
          )}
          <div
            className={cn(
              // Its last button has room around its words, so they end where the page does
              '-mr-3 ml-auto flex items-center gap-2',
              tabs && 'max-md:hidden'
            )}
          >
            <span
              className={cn(
                'hidden items-center gap-2 text-body-sm text-fg-muted',
                tabs ? 'lg:flex' : 'md:flex'
              )}
            >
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
        <div className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-8 lg:py-8">
          <div className="mb-6 lg:mb-0">{sidebar}</div>
          <main id="main" className="min-w-0">
            {children}
          </main>
        </div>
      ) : (
        <main
          id="main"
          className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-8"
        >
          {children}
        </main>
      )}
      {tabs && <TabBar tabs={tabs} />}
    </div>
  )
}
