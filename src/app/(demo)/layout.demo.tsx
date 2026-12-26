import Link from 'next/link'
import type { ReactNode } from 'react'

import AcmeMark from '~icons/acme-mark.svg'
import { siteConfig } from '~lib/site'

/**
 * The demo page: the brand and one wide column. No analytics and no
 * third-party scripts load here.
 */
export default function DemoLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-frame flex-col">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex min-h-14 max-w-5xl items-center px-4 py-2 sm:px-6">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-control text-h4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <AcmeMark
              width={24}
              height={24}
              className="text-brand"
              aria-hidden
            />
            {siteConfig.brand}
          </Link>
        </div>
      </header>
      <main
        id="main"
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12"
      >
        {children}
      </main>
    </div>
  )
}
