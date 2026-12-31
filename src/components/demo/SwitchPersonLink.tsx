'use client'

import { usePathname } from 'next/navigation'

import { AppLink } from '~components/app/AppLink'
import { DEMO_PATH } from '~lib/auth/paths'

/** The areas a visitor is in as one of the demo people. */
const AREAS = ['/app', '/ops']

/** Whether a page is in the app or the console. */
export const inDemoArea = (pathname: string | null) =>
  pathname !== null &&
  AREAS.some((area) => pathname === area || pathname.startsWith(`${area}/`))

/**
 * The banner's way back to /demo, to go on as someone else, as the
 * tour does when Riley takes over from Jordan. It shows in the app and
 * the console only: on the landing and sign-in pages nobody is in as a
 * person, and /demo is where it leads. It is underlined, as a link in
 * running text must not rely on colour.
 */
export function SwitchPersonLink() {
  const pathname = usePathname()
  if (!inDemoArea(pathname)) return null
  return (
    <>
      {' '}
      {/* It forgets the pages from before a payment, as every link here does:
          the way back in as the same person must not show one */}
      <AppLink
        href={DEMO_PATH}
        className="rounded-sm whitespace-nowrap underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-fg"
      >
        Switch person
      </AppLink>
    </>
  )
}
