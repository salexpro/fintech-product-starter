import type { Viewport } from 'next'
import type { ReactNode } from 'react'

import { AreaNotice } from '~components/app/AreaNotice'
import { PausedLine } from '~components/app/PausedLine'
import { Shell } from '~components/app/Shell'
import type { ShellTab } from '~components/app/TabBar'
import { AppProviders } from '~components/providers/AppProviders'
import { getMeta } from '~lib/metadata'
import { showsDemoAuthenticator } from '~server/demo/authenticator'
import { demoMode } from '~server/demo/mode'
import { getPageAccess, meOf, redirectToSignIn } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({ path: '/app', noIndex: true })

/** Lets the tab bar know how much of the bottom the phone keeps. */
export const viewport: Viewport = { viewportFit: 'cover' }

const HOME = { href: '/app', label: 'Home', exact: true }
const TRANSFERS = {
  href: '/app/transfers',
  label: 'Transfers',
  also: ['/app/deposit', '/app/withdraw'],
}
const TRADE = { href: '/app/trade', label: 'Trade' }
const ORDERS = { href: '/app/orders', label: 'Orders' }
const CONVERT = { href: '/app/convert', label: 'Convert' }
const SECURITY = { href: '/app/settings/security', label: 'Security' }
const BUSINESS = { href: '/app/business', label: 'Your business' }
const OPS = { href: '/ops', label: 'Ops console' }

const LINKS = [HOME, TRANSFERS, TRADE, ORDERS, CONVERT, SECURITY]

/** Five at most on a phone. What has no tab of its own is under More. */
const TABS: readonly ShellTab[] = [
  { ...HOME, icon: 'home' },
  { ...TRANSFERS, icon: 'transfers' },
  // An order opens from there, so it stays there
  { ...TRADE, icon: 'trade', also: [ORDERS.href] },
  { ...CONVERT, icon: 'convert' },
  {
    href: '/app/more',
    label: 'More',
    icon: 'more',
    also: [SECURITY.href, '/app/onboarding', BUSINESS.href],
  },
]

/**
 * The customer's side of the product. The session is read here, on the
 * server, for every request: the proxy's redirect is only a shortcut
 * for visitors without a cookie.
 *
 * No analytics and no third-party scripts load in this area.
 */
export default async function CustomerLayout({
  children,
}: {
  children: ReactNode
}) {
  const access = await getPageAccess()
  if (access.status === 'signed_out') redirectToSignIn('/app')
  if (access.status !== 'ready') {
    return <AreaNotice kind={access.status} standalone />
  }
  // For one link and one line. When it cannot be read both are missing, and
  // the rest of the app is not. Read once for each load: a freeze and its end
  // both sign the customer out
  const customer = await getPageCustomer(access.session.user.id).catch(
    () => null
  )
  const links = [
    ...LINKS,
    ...(customer?.kind === 'business' ? [BUSINESS] : []),
    ...(access.permissions.includes('ops:console:access') ? [OPS] : []),
  ]

  return (
    <AppProviders
      me={meOf(access)}
      demoCodes={showsDemoAuthenticator(access.session.user)}
      demoCaps={demoMode()}
    >
      <Shell home="/app" links={links} tabs={TABS} user={access.session.user}>
        {customer?.status === 'restricted' && <PausedLine />}
        {children}
      </Shell>
    </AppProviders>
  )
}
