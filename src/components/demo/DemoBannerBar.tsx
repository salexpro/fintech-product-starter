'use client'

import { usePathname } from 'next/navigation'

import { DEMO_BANNER_TEXT } from './banner-text'
import { SwitchPersonLink } from './SwitchPersonLink'

/**
 * The pages about the starter itself. They show no money a visitor
 * could act on, and their first line should say what the starter is,
 * so the banner leaves them alone.
 */
const ABOUT_THE_STARTER = ['/']

/**
 * The banner's line, for the page it is on. A client component only
 * because the page's path decides whether it shows and whether it ends
 * with the link: the root layout that renders it is the same for every
 * page. The landing page is prerendered, so its HTML has no banner
 * from the first paint.
 */
export function DemoBannerBar() {
  const pathname = usePathname()
  if (pathname !== null && ABOUT_THE_STARTER.includes(pathname)) return null
  return (
    <aside
      aria-label="Demo"
      data-demo-banner
      className="bg-surface-inverse px-3 py-1.5 text-center text-caption text-fg-inverse"
    >
      <p>
        {DEMO_BANNER_TEXT}
        <SwitchPersonLink />
      </p>
    </aside>
  )
}
