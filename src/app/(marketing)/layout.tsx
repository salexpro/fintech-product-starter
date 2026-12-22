import type { ReactNode } from 'react'
import { Analytics } from '@vercel/analytics/next'

import { GlideLinks } from '~components/marketing/GlideLinks'
import { SiteFooter } from '~components/marketing/SiteFooter'
import { SiteHeader } from '~components/marketing/SiteHeader'
import { serverEnv } from '~server/env'

/**
 * Marketing pages. Analytics load here and nowhere else, and only when
 * ANALYTICS_ENABLED is true: the product and the ops console stay free of
 * third-party scripts.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
      <GlideLinks />
      {serverEnv().ANALYTICS_ENABLED && <Analytics />}
    </>
  )
}
