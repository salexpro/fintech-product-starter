'use client'

import { AuthenticatorSetupFlow, startOtherApp } from './AuthenticatorSetup'

/** The setup of another app, on the Security page (startOtherApp). */
export function OtherAppSetup() {
  return (
    <AuthenticatorSetupFlow
      startWithoutPassword={startOtherApp}
      startLabel="Set up the new app"
    />
  )
}
