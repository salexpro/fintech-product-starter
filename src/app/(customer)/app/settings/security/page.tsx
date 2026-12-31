import { HydrationBoundary } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { Card, CardDescription, CardHeader, CardTitle } from '@acme/ui'
import { GET as readBackupCodes } from '~app/api/v1/me/backup-codes/route'
import { GET as readPasskeys } from '~app/api/v1/me/passkeys/route'
import { PageHeader } from '~components/app/PageHeader'
import { DemoAuthenticatorSetup } from '~components/demo/DemoAuthenticatorSetup'
import { AuthenticatorBadge } from '~components/settings/AuthenticatorBadge'
import { AuthenticatorSetupFlow } from '~components/settings/AuthenticatorSetup'
import { BackupCodes } from '~components/settings/BackupCodes'
import { OtherAppSetup } from '~components/settings/OtherAppSetup'
import { OtherSessions } from '~components/settings/OtherSessions'
import { Passkeys } from '~components/settings/Passkeys'
import { DEMO_PASSKEY_NAMES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import { recoveryHoldNote } from '~domain/recovery/recovery'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getRouteRuntime } from '~server/http/runtime'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'
import { seededState } from '~server/pages/seed'
import { wasSecondFactorRemoved } from '~server/recovery/authenticator'

export const metadata = getMeta({
  title: 'Security',
  path: '/app/settings/security',
  noIndex: true,
})

export default async function SecurityPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const { id: userId, twoFactorEnabled: enrolled } = access.session.user
  const { db, auth, now, recoveryHoldHours } = getRouteRuntime()
  // Somebody who came in with a backup code and has set up no new app yet
  const isWithoutApp =
    enrolled &&
    ((await auth.recovery?.authenticator.mayChange(
      db,
      access.session.id,
      now()
    )) ??
      false)
  // The next app is in the place of the one that staff took away
  const startsHold = !enrolled && (await wasSecondFactorRemoved(db, userId))

  // A demo person is shared by every visitor and has neither
  const isOwn = !(demoMode() && isDemoPersonaId(userId))
  const state = await seededState([
    isOwn && enrolled && auth.recovery
      ? asks(readBackupCodes, '/api/v1/me/backup-codes')
      : null,
    isOwn && auth.passkeys ? asks(readPasskeys, '/api/v1/me/passkeys') : null,
  ])

  return (
    <HydrationBoundary state={state}>
      <div className="flex max-w-2xl flex-col gap-4 sm:gap-6">
        <div className="max-sm:mb-2">
          <PageHeader
            title="Security"
            description="How you prove it is you, and where you are signed in."
          />
        </div>

        <Card padding="none" className="divide-y divide-border">
          <Part>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle as="h2">Authenticator app</CardTitle>
                <AuthenticatorBadge enrolled={enrolled} />
              </div>
              <CardDescription>
                {enrolled
                  ? 'We ask for a code from your app when you sign in with your password, and again before a sensitive action, even if you are already signed in. For a new phone, sign in with a backup code, and you can set up the app there.'
                  : 'An app on your phone that shows a new 6-digit code every 30 seconds. With it, your password alone is not enough to get in.'}
              </CardDescription>
            </CardHeader>
            {startsHold && (
              <p className="text-body-sm">
                {recoveryHoldNote(recoveryHoldHours)}
              </p>
            )}
            {!enrolled && <SetUpAuthenticator userId={userId} />}
            {isWithoutApp && <SetUpOtherApp />}
          </Part>

          {enrolled && auth.recovery && (
            <Part>
              <CardHeader>
                <CardTitle as="h2">Backup codes</CardTitle>
                <CardDescription>
                  For when you lose your phone. Each one signs you in once, with
                  your password, in place of the code from your app. It approves
                  nothing, and nothing leaves your account for a while after it.
                </CardDescription>
              </CardHeader>
              <YourBackupCodes userId={userId} />
            </Part>
          )}

          {auth.passkeys && (
            <Part>
              <CardHeader>
                <CardTitle as="h2">Passkeys</CardTitle>
                <CardDescription>
                  Sign in with your fingerprint, your face or your device&apos;s
                  PIN. A passkey takes the place of your password and a code,
                  and it only works on this site.
                </CardDescription>
              </CardHeader>
              <YourPasskeys userId={userId} canAdd={enrolled} />
            </Part>
          )}

          <Part>
            <CardHeader>
              <CardTitle as="h2">Other sessions</CardTitle>
              <CardDescription>
                Sign out everywhere except here. Use it if you lost a device, or
                signed in on a computer that is not yours. We check that it is
                you first.
              </CardDescription>
            </CardHeader>
            <OtherSessions />
          </Part>
        </Card>
      </div>
    </HydrationBoundary>
  )
}

/** One way to prove who you are, or one place you are signed in. */
function Part({ children }: { children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 p-4 sm:p-6">{children}</section>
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

/** Setting up the app on another phone, after signing in without the old one. */
function SetUpOtherApp() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-body-sm">
        You signed in with a backup code. Set up the app on the phone you have
        now. Until then the old one still works.
      </p>
      <OtherAppSetup />
    </div>
  )
}

/**
 * The backup codes of the person. In the demo, a demo person is shared by
 * every visitor and has none to show.
 */
function YourBackupCodes({ userId }: { userId: string }) {
  if (demoMode() && isDemoPersonaId(userId)) {
    return (
      <p className="text-body-sm text-fg-muted">
        {DEMO_PERSON_FIXED_COPY.backupCodes}
      </p>
    )
  }
  return (
    <>
      {demoMode() && (
        <p className="text-body-sm text-fg-muted">
          The demo has no sign-in form, so there is nowhere to use one here.
        </p>
      )}
      <BackupCodes />
    </>
  )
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
