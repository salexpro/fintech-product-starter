import { ShieldAlert, ShieldCheck } from 'lucide-react'

import {
  Badge,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Typography,
} from '@acme/ui'
import { DemoAuthenticatorSetup } from '~components/demo/DemoAuthenticatorSetup'
import { AuthenticatorSetupFlow } from '~components/settings/AuthenticatorSetup'
import { OtherSessions } from '~components/settings/OtherSessions'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Security',
  path: '/app/settings/security',
  noIndex: true,
})

export default async function SecurityPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const enrolled = access.session.user.twoFactorEnabled

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Security
        </Typography>
        <Typography tone="muted">
          How you prove it is you, and where you are signed in.
        </Typography>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle as="h2">Authenticator app</CardTitle>
            {enrolled ? (
              <Badge tone="success">
                <ShieldCheck aria-hidden />
                On
              </Badge>
            ) : (
              <Badge tone="warning">
                <ShieldAlert aria-hidden />
                Off
              </Badge>
            )}
          </div>
          <CardDescription>
            {enrolled
              ? 'We ask for a code from your app when you sign in, and again before a sensitive action, even if you are already signed in.'
              : 'An app on your phone that shows a new 6-digit code every 30 seconds. With it, your password alone is not enough to get in.'}
          </CardDescription>
        </CardHeader>
        {!enrolled && <SetUpAuthenticator userId={access.session.user.id} />}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h2">Other sessions</CardTitle>
          <CardDescription>
            Sign out everywhere except here. Use it if you lost a device, or
            signed in on a computer that is not yours. We ask for your
            authenticator code first.
          </CardDescription>
        </CardHeader>
        <OtherSessions />
      </Card>
    </div>
  )
}

/**
 * The way to set one up. In the demo, a demo person is shared by every
 * visitor and keeps their sign-in as it is, and a visitor who started
 * as a new customer has no password to type, so the server starts it.
 */
function SetUpAuthenticator({ userId }: { userId: string }) {
  if (!demoMode()) return <AuthenticatorSetupFlow />
  if (isDemoPersonaId(userId)) {
    return (
      <p className="text-body-sm text-fg-muted">
        {DEMO_PERSON_FIXED_COPY.signIn}
      </p>
    )
  }
  return <DemoAuthenticatorSetup />
}
