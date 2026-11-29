import type { ReactNode } from 'react'
import { Analytics } from '@vercel/analytics/next'

import { SiteFooter } from '~components/marketing/SiteFooter'
import { SiteHeader } from '~components/marketing/SiteHeader'

/**
 * Marketing pages. Analytics load here and nowhere else: the product and
 * the ops console stay free of third-party scripts.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
      <Analytics />
    </>
  )
}
