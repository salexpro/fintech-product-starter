import 'server-only'

import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server'

import type { StepUpMethod, StepUpScope } from '~domain/step-up/policy'
import type { Executor } from '~server/db/client'

import type { AuthProvider } from './provider'
import type { RecoveryAuth } from './recovery-auth'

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

/** What the browser answers with a passkey it holds. Bytes are base64url. */
export interface PasskeyAssertion {
  id: string
  rawId: string
  type: 'public-key'
  response: {
    clientDataJSON: string
    authenticatorData: string
    signature: string
    userHandle?: string
  }
}

/** What the browser answers for a passkey it made. Bytes are base64url. */
export interface PasskeyRegistration {
  id: string
  rawId: string
  type: 'public-key'
  response: {
    clientDataJSON: string
    attestationObject: string
    transports?: string[]
  }
}

/** What the person hands over to verify. */
export type StepUpProof =
  /** A code from an authenticator app. */
  | { method: 'totp'; code: string }
  /** What the browser answered to a challenge of `passkeys.startStepUp`. */
  | {
      method: 'passkey'
      challengeId: string
      response: PasskeyAssertion
    }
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

/** What a verification is for, and so what its grant is good for. */
export interface StepUpTarget {
  scope: StepUpScope
  /**
   * The digest of the one request it approves
   * (src/domain/step-up/digest.ts). Null for a scope whose grants cover
   * more than one, and for no other.
   */
  requestDigest: string | null
}

/** A challenge is good for the scope and the request it was asked for. */
export interface StepUpVerifyContext extends StepUpTarget {
  /**
   * The caller's transaction. A check reads through it, so that it takes
   * no second connection from the pool the caller already holds one of.
   */
  db: Executor
  headers: Headers
  /** The address the request was sent to. */
  url: string
  now: Date
}

/** A passkey, as the person who owns it sees it. Never the key itself. */
export interface Passkey {
  id: string
  name: string
  /** Whether it stays on one device or is synced between several. */
  synced: boolean
  createdAt: Date
}

/** A challenge for the browser, stored by the server. Good for one try. */
export interface PasskeyChallenge<Options> {
  challengeId: string
  expiresAt: Date
  /** What the browser's WebAuthn call takes, as JSON. */
  options: Options
}

export type StartEnrolmentResult =
  | ({
      ok: true
    } & PasskeyChallenge<PublicKeyCredentialCreationOptionsJSON>)
  | { ok: false; reason: 'authenticator_required' | 'limit_reached' }

export type EnrolPasskeyResult =
  | { ok: true; passkey: Passkey }
  | {
      ok: false
      reason:
        | 'not_verified'
        | 'limit_reached'
        | 'already_added'
        /** A recovery ended the session while the request was under way. */
        | 'session_ended'
    }

/**
 * A person's own passkeys. Every method that takes `db` runs on the
 * caller's transaction, and every one but `list` belongs behind a route
 * that audits it. The caller decides who may ask: step-up is not checked
 * here.
 */
export interface PasskeyAuth {
  list(db: Executor, userId: string): Promise<Passkey[]>
  /** Starts adding one. The person needs an authenticator app first. */
  startEnrolment(
    db: Executor,
    session: AuthSession,
    now: Date
  ): Promise<StartEnrolmentResult>
  /**
   * Adds the passkey the browser made. The challenge is used up by the
   * call, whatever the answer and whatever becomes of `db`.
   */
  enrol(
    db: Executor,
    session: AuthSession,
    input: { challengeId: string; response: PasskeyRegistration },
    context: { url: string; now: Date }
  ): Promise<EnrolPasskeyResult>
  /** Null when the person has no passkey with this id. */
  rename(
    db: Executor,
    userId: string,
    id: string,
    name: string
  ): Promise<{ before: Passkey; passkey: Passkey } | null>
  /** Null when the person has no passkey with this id. */
  remove(db: Executor, userId: string, id: string): Promise<Passkey | null>
  /**
   * A challenge for one step-up, for this session and this target. Null
   * when the person has no passkey. `stepUp.verify` takes the answer.
   */
  startStepUp(
    db: Executor,
    session: AuthSession,
    target: StepUpTarget,
    now: Date
  ): Promise<PasskeyChallenge<PublicKeyCredentialRequestOptionsJSON> | null>
}

/** How the ops console looks for a person. */
export type UserSearch = { email: string } | { nameWords: readonly string[] }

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

  /**
   * The passkeys the app keeps. Null with a provider that keeps them on
   * its own side, and shows its own screen for them.
   */
  readonly passkeys: PasskeyAuth | null

  /**
   * The ways back into an account. Null with a provider that has its own,
   * on its own screens (docs/auth/recovery.md says what is lost then).
   */
  readonly recovery: RecoveryAuth | null

  sessions: {
    /**
     * Ends every session of the user except the given one and returns
     * how many ended. It takes the caller's transaction where the
     * provider keeps sessions in this database.
     */
    revokeOthers(db: Executor, session: AuthSession): Promise<number>
    /**
     * Ends every session of a user and returns how many ended, with what
     * could still become one: a sign-in that waits for its code. For a
     * frozen account and for a recovery. On the caller's transaction, as
     * revokeOthers.
     */
    revokeAll(db: Executor, userId: string): Promise<number>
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
    /**
     * The users with this address, whole and in any case, or with parts of
     * a name that start with each of these words, in any case and order.
     * By name, `limit` at most.
     */
    search(db: Executor, query: UserSearch, limit: number): Promise<AuthUser[]>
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
