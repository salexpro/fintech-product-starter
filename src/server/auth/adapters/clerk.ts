import 'server-only'

import { STEP_UP_POLICY, type StepUpScope } from '~domain/step-up/policy'

import {
  AuthNotConfiguredError,
  type AuthAdapter,
  type CredentialKind,
  type StepUpEvidence,
} from '../adapter'

/**
 * Clerk behind the AuthAdapter: a stub with the claim mapping done.
 *
 * Clerk calls step-up "reverification" and reports it in the session
 * token as the age of each factor. The functions below turn that into
 * what the app needs. They are pure and tested. Reading and verifying
 * the token needs the Clerk SDK and an instance, and until that is
 * wired every adapter method throws AuthNotConfiguredError.
 * docs/auth/clerk.md has the steps.
 */

/** The session token claims this app reads. Verify the token first. */
export interface ClerkClaims {
  sub?: unknown
  sid?: unknown
  /**
   * Factor verification age: minutes since the first and the second
   * factor were last checked, or -1 for a factor that was not.
   */
  fva?: unknown
}

/** The shape Clerk's `has({ reverification })` takes. */
export interface ClerkReverification {
  level: 'second_factor'
  afterMinutes: number
}

/**
 * The reverification to ask Clerk for, from the app's own policy. Clerk
 * counts in whole minutes, so a window is rounded down and never grows.
 */
export function clerkReverificationFor(
  scope: StepUpScope
): ClerkReverification {
  return {
    level: 'second_factor',
    afterMinutes: Math.max(
      1,
      Math.floor(STEP_UP_POLICY[scope].windowSeconds / 60)
    ),
  }
}

/**
 * Step-up evidence from Clerk claims, or null when they prove nothing.
 *
 * The age is in whole minutes, so "3" means anything from three to just
 * under four minutes ago. It is read as the older end: a grant may then
 * be up to a minute shorter than the policy allows, and never longer.
 *
 * Read this before wiring a single-use scope. The reference is made
 * from that rounded time, so two requests that carry the same
 * reverification can get references one minute apart, and the unique
 * index would then let one reverification make two grants. For a scope
 * that must be spent once, record the reverification on the server when
 * it happens and use the id of that record as the reference.
 */
export function stepUpEvidenceFromClerk(
  claims: ClerkClaims,
  now: Date
): StepUpEvidence | null {
  if (!Array.isArray(claims.fva) || claims.fva.length !== 2) return null
  const secondFactorAge: unknown = claims.fva[1]
  if (
    typeof secondFactorAge !== 'number' ||
    !Number.isSafeInteger(secondFactorAge) ||
    secondFactorAge < 0
  ) {
    return null
  }
  const verifiedAt = new Date(now.getTime() - (secondFactorAge + 1) * 60_000)
  return {
    method: 'provider',
    verifiedAt,
    ...(typeof claims.sid === 'string' && claims.sid
      ? {
          reference: `clerk:${claims.sid}:${Math.floor(verifiedAt.getTime() / 60_000)}`,
        }
      : {}),
  }
}

/** The token types Clerk can authenticate a request with. */
export type ClerkTokenType =
  'session_token' | 'api_key' | 'm2m_token' | 'oauth_token'

/** Only a session token has a person behind it who can see a prompt. */
export function credentialKindFromClerk(
  tokenType: ClerkTokenType
): CredentialKind {
  return tokenType === 'session_token' ? 'session' : 'api_key'
}

const notWired = (operation: string) => (): never => {
  throw new AuthNotConfiguredError('clerk', operation)
}

export function createClerkAdapter(): AuthAdapter {
  return {
    provider: 'clerk',
    // Wire: auth() from the Clerk SDK, mapped to an AuthSession
    getSession: async () => notWired('getSession')(),
    // Wire: credentialKindFromClerk(auth().tokenType)
    credentialKind: notWired('credentialKind'),
    stepUp: {
      // Wire: ['provider'] when the user has a second factor
      methods: async () => notWired('stepUp.methods')(),
      // Wire: stepUpEvidenceFromClerk(sessionClaims, now)
      verify: async () => notWired('stepUp.verify')(),
    },
    // Clerk keeps passkeys itself, and signs in with them on its own screen
    passkeys: null,
    // And so are the ways back in. Have it tell the app of one, or money can
    // leave right after it (docs/auth/recovery.md)
    recovery: null,
    sessions: {
      // Wire: clerkClient.sessions.revokeSession for each other session
      revokeOthers: async () => notWired('sessions.revokeOthers')(),
      // Wire: the same, for every session of the user
      revokeAll: async () => notWired('sessions.revokeAll')(),
    },
    users: {
      // Wire: clerkClient.users.getUser and getUserList
      find: async () => notWired('users.find')(),
      findMany: async () => notWired('users.findMany')(),
      list: async () => notWired('users.list')(),
      // Wire: clerkClient.users.getUserList, by address or by name
      search: async () => notWired('users.search')(),
    },
  }
}
