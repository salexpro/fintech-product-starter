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
import { Passkeys } from '~components/settings/Passkeys'
import { DEMO_PASSKEY_NAMES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getRouteRuntime } from '~server/http/runtime'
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
              ? 'We ask for a code from your app when you sign in with your password, and again before a sensitive action, even if you are already signed in.'
              : 'An app on your phone that shows a new 6-digit code every 30 seconds. With it, your password alone is not enough to get in.'}
          </CardDescription>
        </CardHeader>
        {!enrolled && <SetUpAuthenticator userId={access.session.user.id} />}
      </Card>

      {getRouteRuntime().auth.passkeys && (
        <Card>
          <CardHeader>
            <CardTitle as="h2">Passkeys</CardTitle>
            <CardDescription>
              Sign in with your fingerprint, your face or your device&apos;s
              PIN. A passkey takes the place of your password and a code, and it
              only works on this site. Without a working passkey you need both
              your password and your authenticator app, and if you lose one of
              them then, there is no way back in.
            </CardDescription>
          </CardHeader>
          <YourPasskeys userId={access.session.user.id} canAdd={enrolled} />
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle as="h2">Other sessions</CardTitle>
          <CardDescription>
            Sign out everywhere except here. Use it if you lost a device, or
            signed in on a computer that is not yours. We check that it is you
            first.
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

/**
 * The passkeys of the person. In the demo, a demo person is shared by
 * every visitor and has none. A visitor who started as a new customer
 * can add one, picks its name from a list, and is told that the demo
 * forgets it while their device does not.
 */
function YourPasskeys({ userId, canAdd }: { userId: string; canAdd: boolean }) {
  if (!demoMode()) return <Passkeys canAdd={canAdd} />
  if (isDemoPersonaId(userId)) {
    return (
      <p className="text-body-sm text-fg-muted">
        {DEMO_PERSON_FIXED_COPY.passkeys}
      </p>
    )
  }
  return (
    <>
      <p className="text-body-sm text-fg-muted">
        The demo forgets this passkey tonight. Your device does not, so delete
        it there. The demo has no sign-in form: use the passkey where a code is
        asked for.
      </p>
      <Passkeys canAdd={canAdd} nameChoices={DEMO_PASSKEY_NAMES} />
    </>
  )
}
