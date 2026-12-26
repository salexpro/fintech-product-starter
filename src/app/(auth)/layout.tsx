import Link from 'next/link'
import type { ReactNode } from 'react'

import { SignedOutProviders } from '~components/providers/SignedOutProviders'
import AcmeMark from '~icons/acme-mark.svg'
import { siteConfig } from '~lib/site'

/**
 * The sign-in pages: one centred column and nothing else. No analytics
 * and no third-party scripts load here.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-frame flex-col items-center justify-center gap-8 px-4 py-12">
      <header>
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-control text-h3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AcmeMark width={32} height={32} className="text-brand" aria-hidden />
          {siteConfig.brand}
        </Link>
      </header>
      <main id="main" className="w-full max-w-sm">
        <SignedOutProviders>{children}</SignedOutProviders>
      </main>
    </div>
  )
}
