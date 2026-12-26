'use client'

import { useState } from 'react'

import {
  AuthenticatorSetupFlow,
  startOtherApp,
} from '~components/settings/AuthenticatorSetup'

import { AuthCard } from './AuthCard'

/**
 * What somebody sees first who came in with a backup code: how to set up
 * the app on their new phone. It can wait, since the one from before goes on
 * working, and the Security page offers it again.
 */
export function NewAppStep({
  hasNewPassword = false,
  onAppOn,
  onDone,
}: {
  /** Whether they set a new password on the way in. */
  hasNewPassword?: boolean
  /** As soon as the app is on, with its codes still on the screen. */
  onAppOn?: () => void
  onDone: () => void
}) {
  const [isOn, setIsOn] = useState(false)
  return (
    <AuthCard
      title={isOn ? 'Your new app is on' : 'Set up your new app'}
      description={
        isOn
          ? 'The old one has stopped working, with its backup codes and every passkey.'
          : `${hasNewPassword ? 'Your password is changed, and you are signed in.' : 'You are signed in.'} Set up the authenticator app on the phone you have now. After that the old one stops working, with its backup codes and every passkey.`
      }
    >
      <AuthenticatorSetupFlow
        startWithoutPassword={startOtherApp}
        startLabel="Set up the new app"
        onAppOn={() => {
          setIsOn(true)
          onAppOn?.()
        }}
        onDone={onDone}
        onSkip={onDone}
      />
    </AuthCard>
  )
}
