import 'server-only'

import type { StepUpMethod } from '~domain/step-up/policy'
import type { Executor } from '~server/db/client'

import type { AuthProvider } from './provider'

/**
 * The seam between the app and its identity provider.
 *
 * Everything outside src/server/auth talks to this interface and to the
 * types below. Better Auth is the default behind it, and Auth0 and Clerk
 * have stubs. Swapping the provider means writing one adapter, not
 * touching routes, pages or the step-up guard.
 */

/** What a request authenticated with. */
export const CREDENTIAL_KINDS = [
  /** A person in a browser, who can be shown a prompt. */
  'session',
  /** A machine credential. Nobody is there to answer a prompt. */
  'api_key',
] as const
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number]

export interface AuthUser {
  /** The provider's id for the user. Opaque: never parse it. */
  id: string
  email: string
  name: string
  /** Whether the user has a second factor set up. */
  twoFactorEnabled: boolean
}

/** A signed-in user and the session that proves it. */
export interface AuthSession {
  /** The provider's id for the session. Step-up grants are tied to it. */
  id: string
  user: AuthUser
  expiresAt: Date
}

/** Proof of a fresh second-factor check. */
export interface StepUpEvidence {
  method: StepUpMethod
  /** When the factor was checked, by the clock of whoever checked it. */
  verifiedAt: Date
  /**
   * What identifies this one proof, such as the time step of a TOTP
   * code. One proof gives one grant, so a seen code cannot be replayed.
   */
  reference?: string
}

/** What the person hands over to verify. */
export type StepUpProof =
  /** A code from an authenticator app. */
  | { method: 'totp'; code: string }
  /**
   * The provider checked the factor on its own screen, and the session
   * now carries the claims that say so.
   */
  | { method: 'provider' }

export type StepUpFailure =
  /** The code was wrong, expired or malformed. */
  | 'invalid_proof'
  /** The user has no factor of this kind. */
  | 'not_enrolled'
  /** The adapter does not check this kind of proof. */
  | 'method_not_supported'

export type StepUpVerification =
  { ok: true; evidence: StepUpEvidence } | { ok: false; reason: StepUpFailure }

export interface StepUpVerifyContext {
  headers: Headers
  now: Date
}

export interface AuthAdapter {
  readonly provider: AuthProvider

  /** The session a request carries, or null. Never throws for "none". */
  getSession(headers: Headers): Promise<AuthSession | null>

  /** What kind of credential the session came from. */
  credentialKind(session: AuthSession): CredentialKind

  stepUp: {
    /** The ways this user can verify right now. Empty means none. */
    methods(session: AuthSession): Promise<StepUpMethod[]>
    /**
     * Checks a proof and says when and how the factor was verified. It
     * issues nothing: the grant is written by the app, in its own table,
     * whatever the provider.
     */
    verify(
      session: AuthSession,
      proof: StepUpProof,
      context: StepUpVerifyContext
    ): Promise<StepUpVerification>
  }

  sessions: {
    /**
     * Ends every session of the user except the given one and returns
     * how many ended. It takes the caller's transaction where the
     * provider keeps sessions in this database.
     */
    revokeOthers(db: Executor, session: AuthSession): Promise<number>
  }

  users: {
    find(db: Executor, id: string): Promise<AuthUser | null>
    /**
     * The users with these ids, in one call: one query, or one request
     * to a provider. An id it does not know is left out, and the order
     * is not kept. For a screen that names the people on a page.
     */
    findMany(db: Executor, ids: readonly string[]): Promise<AuthUser[]>
    /** Users by name, for the ops console. */
    list(
      db: Executor,
      options?: { limit?: number; offset?: number }
    ): Promise<AuthUser[]>
  }
}

export interface ProvisionUserInput {
  /** A fixed id, so provisioning the same user again updates it. */
  id: string
  email: string
  name: string
  password: string
  /**
   * Gives the user a confirmed authenticator with this secret. Left
   * out, the user's second factor is not touched.
   */
  totpSecret?: string
}

/**
 * Creates a user who can sign in, or brings an existing one in line
 * with the input. For the seed and the tests: real users come in
 * through the provider's own sign-up.
 */
export type UserProvisioner = (
  db: Executor,
  input: ProvisionUserInput
) => Promise<AuthUser>

/** An adapter that exists but has not been wired to its provider yet. */
export class AuthNotConfiguredError extends Error {
  override name = 'AuthNotConfiguredError'

  constructor(
    public readonly provider: AuthProvider,
    public readonly operation: string
  ) {
    super(
      `The ${provider} adapter is a stub: ${operation} is not wired yet. See docs/auth/${provider}.md`
    )
  }
}
