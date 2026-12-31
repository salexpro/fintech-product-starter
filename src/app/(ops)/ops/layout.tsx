import { ShieldOff } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { AreaNotice } from '~components/app/AreaNotice'
import { Shell } from '~components/app/Shell'
import { opsNavFor } from '~components/ops/ops-nav'
import { EmergencyStopBanner } from '~components/ops/outbox/EmergencyStopBanner'
import { OpsNav } from '~components/ops/OpsNav'
import { AppProviders } from '~components/providers/AppProviders'
import { getMeta } from '~lib/metadata'
import { serverEnv } from '~server/env'
import { emergencyStopOn } from '~server/outbox/ops-stop'
import { showsDemoAuthenticator } from '~server/demo/authenticator'
import { getPageAccess, meOf, redirectToSignIn } from '~server/pages/access'

export const metadata = getMeta({ path: '/ops', noIndex: true })

/**
 * The ops console, for staff. Like the customer area it reads the
 * session on the server for every request. On top of that it needs the
 * permission to open the console: a signed-in customer gets a page that
 * says so and nothing of the console.
 *
 * No analytics and no third-party scripts load in this area.
 */
export default async function OpsLayout({ children }: { children: ReactNode }) {
  const access = await getPageAccess()
  if (access.status === 'signed_out') redirectToSignIn('/ops')
  if (access.status !== 'ready') {
    return <AreaNotice kind={access.status} standalone />
  }
  if (!access.permissions.includes('ops:console:access')) {
    return (
      <AreaNotice
        kind="forbidden"
        standalone
        action={
          <Button asChild variant="outline">
            <Link href="/app">Go to your account</Link>
          </Button>
        }
      />
    )
  }

  return (
    <AppProviders
      me={meOf(access)}
      demoCodes={showsDemoAuthenticator(access.session.user)}
    >
      <Shell
        home="/ops"
        area="Ops"
        links={[{ href: '/app', label: 'Your account', exact: true }]}
        sidebar={<OpsNav groups={opsNavFor(access.permissions)} />}
        user={access.session.user}
      >
        {serverEnv().STEP_UP_ENFORCEMENT === 'off' && (
          <p
            role="alert"
            className="mb-6 flex items-start gap-2 rounded-control border border-danger-100 bg-danger-10 px-4 py-3 text-body-sm text-danger-100"
          >
            <ShieldOff aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              Step-up checks are switched off for this deployment. Sensitive
              actions go through without a fresh code, and each one is written
              to the audit log as critical.
            </span>
          </p>
        )}
        {access.permissions.includes('ops:outbox:read') && (
          <EmergencyStopBanner initiallyOn={await emergencyStopOn()} />
        )}
        {children}
      </Shell>
    </AppProviders>
  )
}
