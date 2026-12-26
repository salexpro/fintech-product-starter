import 'server-only'

import { getDb, getImmediateDb } from '~server/db/client'
import { serverEnv } from '~server/env'

import {
  AuthNotConfiguredError,
  type AuthAdapter,
  type UserProvisioner,
} from './adapter'
import { createAuth0Adapter } from './adapters/auth0'
import { createClerkAdapter } from './adapters/clerk'
import { createBetterAuthAdapter } from './better-auth/adapter'
import { getBetterAuth } from './better-auth/auth'
import { provisionUser } from './better-auth/provision'
import type { AuthProvider } from './provider'

export * from './adapter'
export { AUTH_PROVIDERS, type AuthProvider } from './provider'

const adapters: Record<AuthProvider, () => AuthAdapter> = {
  'better-auth': () =>
    createBetterAuthAdapter({
      auth: getBetterAuth(),
      db: getDb(),
      immediateDb: getImmediateDb(),
    }),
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

/**
 * How the seed creates its users with the selected provider. A hosted
 * provider keeps its users elsewhere, so there the demo users are made
 * in its dashboard and this throws.
 */
export function getUserProvisioner(
  provider: AuthProvider = serverEnv().AUTH_PROVIDER
): UserProvisioner {
  if (provider !== 'better-auth') {
    throw new AuthNotConfiguredError(provider, 'provisionUser')
  }
  return (db, input) => provisionUser(getBetterAuth(), db, input)
}
