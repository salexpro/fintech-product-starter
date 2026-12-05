import type { ReactNode } from 'react'

import { AreaNotice } from '~components/app/AreaNotice'
import { Shell } from '~components/app/Shell'
import { AppProviders } from '~components/providers/AppProviders'
import { getMeta } from '~lib/metadata'
import { showsDemoAuthenticator } from '~server/demo/authenticator'
import { demoMode } from '~server/demo/mode'
import { getPageAccess, meOf, redirectToSignIn } from '~server/pages/access'

export const metadata = getMeta({ path: '/app', noIndex: true })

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

  const links = [
    { href: '/app', label: 'Overview', exact: true },
    { href: '/app/transfers', label: 'Transfers' },
    { href: '/app/trade', label: 'Trade' },
    { href: '/app/orders', label: 'Orders' },
    { href: '/app/convert', label: 'Convert' },
    { href: '/app/settings/security', label: 'Security' },
    ...(access.permissions.includes('ops:console:access')
      ? [{ href: '/ops', label: 'Ops console' }]
      : []),
  ]

  return (
    <AppProviders
      me={meOf(access)}
      demoCodes={showsDemoAuthenticator(access.session.user)}
      demoCaps={demoMode()}
    >
      <Shell home="/app" links={links} user={access.session.user}>
        {children}
      </Shell>
    </AppProviders>
  )
}
