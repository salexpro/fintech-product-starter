import 'server-only'

import {
  AuthNotConfiguredError,
  type AuthAdapter,
  type CredentialKind,
  type StepUpEvidence,
} from '../adapter'

/**
 * Auth0 behind the AuthAdapter: a stub with the claim mapping done.
 *
 * The functions below turn verified token claims into what the app
 * needs. They are pure and tested. What is missing is the part that
 * needs the Auth0 SDK and a tenant: reading and verifying the token.
 * Until that is wired, every adapter method throws
 * AuthNotConfiguredError. docs/auth/auth0.md has the steps.
 */

/** The claims this app reads. Verify the token before trusting them. */
export interface Auth0Claims {
  sub?: unknown
  /** Session id. */
  sid?: unknown
  /** Authentication methods. Contains `mfa` after a second factor. */
  amr?: unknown
  /** When the user last authenticated, in seconds since the epoch. */
  auth_time?: unknown
  /** Grant type. `client-credentials` for machine-to-machine tokens. */
  gty?: unknown
}

/** The value Auth0 puts in `amr` when a second factor was checked. */
const AMR_MFA = 'mfa'

/** What to ask Auth0 for, so the token it returns can prove a step-up. */
export const AUTH0_STEP_UP_REQUEST = {
  acr_values: 'http://schemas.openid.net/pape/policies/2007/06/multi-factor',
  /** Forces a new authentication, so `auth_time` is now. */
  max_age: 0,
} as const

/**
 * Step-up evidence from Auth0 claims, or null when they prove nothing.
 *
 * Both claims are needed. `amr` says a second factor was used, and
 * `auth_time` says when. A token with `mfa` but no time could be from
 * this morning, so it is not evidence of anything fresh.
 */
export function stepUpEvidenceFromAuth0(
  claims: Auth0Claims
): StepUpEvidence | null {
  const methods = Array.isArray(claims.amr) ? claims.amr : []
  if (!methods.includes(AMR_MFA)) return null
  const authTime = claims.auth_time
  if (
    typeof authTime !== 'number' ||
    !Number.isSafeInteger(authTime) ||
    authTime <= 0
  ) {
    return null
  }
  return {
    method: 'provider',
    verifiedAt: new Date(authTime * 1000),
    // One authentication gives one grant per scope at most
    ...(typeof claims.sid === 'string' && claims.sid
      ? { reference: `auth0:${claims.sid}:${authTime}` }
      : {}),
  }
}

/** A machine-to-machine token has nobody behind it to answer a prompt. */
export function credentialKindFromAuth0(claims: Auth0Claims): CredentialKind {
  if (claims.gty === 'client-credentials') return 'api_key'
  if (typeof claims.sub === 'string' && claims.sub.endsWith('@clients')) {
    return 'api_key'
  }
  return 'session'
}

const notWired = (operation: string) => (): never => {
  throw new AuthNotConfiguredError('auth0', operation)
}

export function createAuth0Adapter(): AuthAdapter {
  return {
    provider: 'auth0',
    // Wire: read the session with the Auth0 SDK and map `sub`, `sid`,
    // the profile and the expiry to an AuthSession.
    getSession: async () => notWired('getSession')(),
    // Wire: credentialKindFromAuth0(claims)
    credentialKind: notWired('credentialKind'),
    stepUp: {
      // Wire: ['provider'] when the tenant has MFA turned on
      methods: async () => notWired('stepUp.methods')(),
      // Wire: stepUpEvidenceFromAuth0(claims of the fresh token)
      verify: async () => notWired('stepUp.verify')(),
    },
    // Auth0 keeps passkeys itself, and signs in with them on its own screen
    passkeys: null,
    // And so are the ways back in. Have it tell the app of one, or money can
    // leave right after it (docs/auth/recovery.md)
    recovery: null,
    sessions: {
      // Wire: the Management API. List the user's sessions and delete
      // every one but this.
      revokeOthers: async () => notWired('sessions.revokeOthers')(),
      // Wire: the Management API. Delete every session of the user, and
      // have the app refuse a session cookie from before.
      revokeAll: async () => notWired('sessions.revokeAll')(),
    },
    users: {
      // Wire: the Management API, GET /api/v2/users
      find: async () => notWired('users.find')(),
      findMany: async () => notWired('users.findMany')(),
      list: async () => notWired('users.list')(),
      // Wire: the Management API, GET /api/v2/users with a query
      search: async () => notWired('users.search')(),
    },
  }
}
