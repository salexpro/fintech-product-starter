'use client'

import { AuthenticatorSetupFlow } from '~components/settings/AuthenticatorSetup'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'

/**
 * Setting up an authenticator app as a visitor who started as a new
 * customer. Such a visitor never saw a password, so the server starts
 * the setup with the one it gave them, and the rest is the usual flow:
 * add the key to your own app, then confirm it with a code.
 */
export function DemoAuthenticatorSetup() {
  return (
    <AuthenticatorSetupFlow
      startWithoutPassword={async () => {
        try {
          const { data } = await api.POST('/api/demo/authenticator/setup')
          if (!data) throw new Error('No answer')
          return { ok: true, uri: data.uri, manualKey: data.manualKey }
        } catch (error) {
          return { ok: false, message: errorMessage(error) }
        }
      }}
    />
  )
}
