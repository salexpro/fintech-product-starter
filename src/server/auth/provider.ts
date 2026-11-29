import 'server-only'

/**
 * The identity providers the app can sit behind. AUTH_PROVIDER picks
 * one, and src/server/auth/index.ts returns its adapter.
 */
export const AUTH_PROVIDERS = ['better-auth', 'auth0', 'clerk'] as const
export type AuthProvider = (typeof AUTH_PROVIDERS)[number]
