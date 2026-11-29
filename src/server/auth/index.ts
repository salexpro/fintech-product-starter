import 'server-only'

import { getDb } from '~server/db/client'
import { serverEnv } from '~server/env'

import type { AuthAdapter } from './adapter'
import { createAuth0Adapter } from './adapters/auth0'
import { createClerkAdapter } from './adapters/clerk'
import { createBetterAuthAdapter } from './better-auth/adapter'
import { getBetterAuth } from './better-auth/auth'
import type { AuthProvider } from './provider'

export * from './adapter'
export { AUTH_PROVIDERS, type AuthProvider } from './provider'

const adapters: Record<AuthProvider, () => AuthAdapter> = {
  'better-auth': () =>
    createBetterAuthAdapter({ auth: getBetterAuth(), db: getDb() }),
  auth0: createAuth0Adapter,
  clerk: createClerkAdapter,
}

let cached: { provider: AuthProvider; adapter: AuthAdapter } | undefined

/**
 * The adapter AUTH_PROVIDER selects. Routes, pages and the step-up
 * guard get their sessions here and nowhere else.
 */
export function getAuthAdapter(
  provider: AuthProvider = serverEnv().AUTH_PROVIDER
): AuthAdapter {
  if (cached?.provider !== provider) {
    cached = { provider, adapter: adapters[provider]() }
  }
  return cached.adapter
}
