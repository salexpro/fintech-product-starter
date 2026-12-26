import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { createAuthClient } from 'better-auth/client'
import { twoFactorClient } from 'better-auth/client/plugins'

import type { AuthClient, AuthResult } from './auth-client'
import { answerWithPasskey, passkeyMessage } from './passkeys'

// The one file in the browser that knows the provider is Better Auth.
// It calls the endpoints under /api/auth and turns their answers into
// the provider-neutral results of AuthClient, with this app's wording.

type Client = ReturnType<typeof create>

const create = () =>
  createAuthClient({
    basePath: '/api/auth',
    plugins: [twoFactorClient()],
  })

let cached: Client | undefined

// Made on first use. That is always in the browser, where the client
// can read the origin of the page.
const client = () => (cached ??= create())

interface ProviderError {
  status: number
  code?: string
  message?: string
}

const GENERIC = 'That did not work. Try again.'

/** This app's wording for the provider's error codes. */
const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'The email or password is not right.',
  INVALID_PASSWORD: 'The password is not right.',
  INVALID_CODE: 'That code is not right. Check the app and try again.',
  INVALID_TWO_FACTOR_COOKIE: 'That took too long. Sign in again.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Too many tries. Sign in again.',
  SIGN_IN_AGAIN: 'Somebody just got back into this account. Sign in again.',
  // As lockedForNow in src/server/recovery/problems.ts says it
  ACCOUNT_TEMPORARILY_LOCKED:
    'Too many wrong codes. Wait 15 minutes, then try again. If they were not yours, somebody knows your password: set a new one.',
  TOTP_ALREADY_ENABLED: 'An authenticator app is already set up.',
  PASSKEY_SIGN_IN_FAILED:
    'That passkey did not work. It may have been removed. Use your password.',
}

function messageFor(error: ProviderError | null): string {
  if (!error) return GENERIC
  // The code first: a lock after ten wrong codes is a 429 as well, and it
  // lasts longer than a moment
  const known = error.code && MESSAGES[error.code]
  if (known) return known
  if (error.status === 429) return 'Too many tries. Wait a moment.'
  if (error.status === 503) return 'Sign-in is not available right now.'
  return GENERIC
}

const result = (error: ProviderError | null): AuthResult =>
  error ? { ok: false, message: messageFor(error) } : { ok: true }

/** A call that cannot reach the server answers like a failed one. */
async function attempt<Value>(
  call: () => Promise<{ data: Value | null; error: ProviderError | null }>
): Promise<{ data: Value | null; error: ProviderError | null }> {
  try {
    return await call()
  } catch {
    return { data: null, error: { status: 0 } }
  }
}

export const betterAuthClient: AuthClient = {
  async signIn({ email, password }) {
    const { data, error } = await attempt(() =>
      client().signIn.email({ email, password })
    )
    if (error || !data) return { status: 'failed', message: messageFor(error) }
    if ('twoFactorRedirect' in data && data.twoFactorRedirect) {
      return { status: 'second_factor' }
    }
    return { status: 'signed_in' }
  },

  async verifySignInCode(code) {
    const { error } = await attempt(() =>
      client().twoFactor.verifyTotp({ code })
    )
    return result(error)
  },

  // By hand, and not through the plugin's own client: that one loads the
  // whole WebAuthn library with every page that calls the API
  async signInWithPasskey() {
    const start = await attempt(() =>
      client().$fetch<PublicKeyCredentialRequestOptionsJSON>(
        '/passkey/generate-authenticate-options',
        { method: 'GET' }
      )
    )
    if (start.error || !start.data) return result(start.error ?? { status: 0 })
    let response
    try {
      response = await answerWithPasskey(start.data)
    } catch (error) {
      return { ok: false, message: passkeyMessage(error) }
    }
    const { error } = await attempt(() =>
      client().$fetch('/passkey/verify-authentication', {
        method: 'POST',
        body: { response },
      })
    )
    return result(error)
  },

  async signOut() {
    await attempt(() => client().signOut())
  },

  async refreshSession() {
    const { data } = await attempt(() => client().getSession())
    return data !== null
  },

  authenticator: {
    async start(password) {
      const { data, error } = await attempt(() =>
        client().twoFactor.enable({ password })
      )
      const uri = data && 'totpURI' in data ? data.totpURI : undefined
      if (error || !uri) return { ok: false, message: messageFor(error) }
      return {
        ok: true,
        uri,
        manualKey: new URL(uri).searchParams.get('secret') ?? '',
      }
    },
  },
}
