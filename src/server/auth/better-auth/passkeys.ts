import 'server-only'

import { getAuthenticatorName } from '@better-auth/passkey'
import { base64 } from '@better-auth/utils/base64'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server'
import {
  decodeAttestationObject,
  isoBase64URL,
} from '@simplewebauthn/server/helpers'
import { and, asc, count, eq, gt, lte, or, sql } from 'drizzle-orm'
import { createHash } from 'node:crypto'

import {
  MAX_PASSKEYS,
  PASSKEY_CHALLENGE_SECONDS,
  PASSKEY_DEFAULT_NAME,
  type PasskeyChallengePurpose,
} from '~domain/passkeys/passkey'
import type { StepUpScope } from '~domain/step-up/policy'
import { siteConfig } from '~lib/site'
import type { Db, Executor } from '~server/db/client'
import { authPasskey, authPasskeyChallenge } from '~server/db/schema'

import type {
  AuthSession,
  Passkey,
  PasskeyAssertion,
  PasskeyAuth,
  PasskeyRegistration,
  StepUpTarget,
  StepUpVerification,
} from '../adapter'
import { lockSession } from './user-lock'

/**
 * What a passkey has to be, for the plugin's sign-in and for the app.
 *
 * - User verification is required everywhere. The device checks a
 *   fingerprint, a face or a PIN, which is what makes a passkey two
 *   factors and lets it stand in for a password and a code.
 * - The device has to be able to find the passkey by itself, because
 *   sign-in does not ask who the person is first.
 */
export const PASSKEY_SELECTION = {
  residentKey: 'required',
  userVerification: 'required',
} as const

/** Ways to reach a device that a browser may name. Anything else is dropped. */
const TRANSPORTS: readonly string[] = [
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
] satisfies AuthenticatorTransportFuture[]

const readTransports = (values: readonly string[]) =>
  values.filter((value) =>
    TRANSPORTS.includes(value)
  ) as AuthenticatorTransportFuture[]

const viewColumns = {
  id: authPasskey.id,
  name: authPasskey.name,
  deviceType: authPasskey.deviceType,
  createdAt: authPasskey.createdAt,
}

const viewOf = ({
  deviceType,
  ...rest
}: Pick<
  typeof authPasskey.$inferSelect,
  'id' | 'name' | 'deviceType' | 'createdAt'
>): Passkey => ({ ...rest, synced: deviceType === 'multiDevice' })

/**
 * The id a device files a passkey under: the same for every passkey of
 * one person, so a new one on the same device takes the place of an old
 * one instead of sitting next to it. A digest, so it says nothing about
 * the account.
 */
const userHandle = (userId: string) =>
  new Uint8Array(createHash('sha256').update(`passkey:${userId}`).digest())

const RANDOM_BYTES = 32

/**
 * What a device signs to answer a step-up: random bytes, and after them
 * the digest of the request that is approved, where the scope covers one.
 * So the signature is over the amount and the payee as well, and an answer
 * for one payment is worth nothing for another.
 */
const stepUpChallenge = (requestDigest: string | null) =>
  new Uint8Array(
    Buffer.concat([
      crypto.getRandomValues(new Uint8Array(RANDOM_BYTES)),
      Buffer.from(requestDigest ?? '', 'hex'),
    ])
  )

/** Whether a stored challenge was made for this request, or for none. */
const isChallengeFor = (challenge: string, requestDigest: string | null) =>
  Buffer.from(challenge, 'base64url').toString('hex', RANDOM_BYTES) ===
  (requestDigest ?? '')

const isUniqueViolation = (error: unknown): boolean => {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === '23505') return true
  }
  return false
}

/**
 * Whether the proof of origin that came with a new passkey is one the
 * app asked for. It asks for none, and a browser then sends `none`, or
 * a device's signature over itself with no certificate.
 *
 * Checked before the verifier runs, and not left to it: for some formats
 * the verifier follows the revocation address inside the certificates it
 * was sent, which would let a signed-in person make the server call an
 * address of their choice.
 */
function hasNoCertificate(attestationObject: string): boolean {
  const decoded = decodeAttestationObject(
    isoBase64URL.toBuffer(attestationObject)
  )
  const format = decoded.get('fmt')
  if (format === 'none') return true
  return format === 'packed' && decoded.get('attStmt').get('x5c') === undefined
}

export interface PasskeyConfig {
  /**
   * Apart from any request's transaction (getImmediateDb). A challenge
   * is used up on it, so a refusal that rolls the request back does not
   * give the challenge back.
   */
  immediateDb: Db
  /** The site a passkey belongs to: the host of the public address. */
  relyingPartyId: string
  /** The origins an answer may come from, for a request sent to `url`. */
  originsFor(url: string): string[]
  /** Whether the person has a confirmed authenticator app. */
  hasAuthenticator(executor: Executor, userId: string): Promise<boolean>
}

export interface BetterAuthPasskeys extends PasskeyAuth {
  has(executor: Executor, userId: string): Promise<boolean>
  verifyStepUp(
    session: AuthSession,
    input: { challengeId: string; response: PasskeyAssertion },
    context: StepUpTarget & { db: Executor; url: string; now: Date }
  ): Promise<StepUpVerification>
}

/**
 * Adding, naming and removing passkeys, and answering a step-up with one.
 *
 * Better Auth's passkey plugin signs people in with the rows written
 * here, and does nothing else. Its own check always makes a new session
 * and does not know what it is for, so it cannot be the step-up check,
 * and its endpoints for managing passkeys ask for no step-up and leave
 * no audit row. See docs/adr/0016-passkeys.md.
 */
export function createPasskeys({
  immediateDb,
  relyingPartyId,
  originsFor,
  hasAuthenticator,
}: PasskeyConfig): BetterAuthPasskeys {
  const credentialsOf = async (executor: Executor, userId: string) => {
    const rows = await executor
      .select({
        id: authPasskey.credentialID,
        transports: authPasskey.transports,
      })
      .from(authPasskey)
      .where(eq(authPasskey.userId, userId))
      .orderBy(asc(authPasskey.createdAt))
    return rows.map((row) => ({
      id: row.id,
      transports: readTransports(row.transports?.split(',') ?? []),
    }))
  }

  async function storeChallenge(
    executor: Executor,
    session: AuthSession,
    input: {
      challenge: string
      purpose: PasskeyChallengePurpose
      scope: StepUpScope | null
      now: Date
    }
  ) {
    const expiresAt = new Date(
      input.now.getTime() + PASSKEY_CHALLENGE_SECONDS[input.purpose] * 1000
    )
    const [row] = await executor
      .insert(authPasskeyChallenge)
      .values({
        challenge: input.challenge,
        purpose: input.purpose,
        scope: input.scope,
        userId: session.user.id,
        sessionId: session.id,
        createdAt: input.now,
        expiresAt,
      })
      .returning({ id: authPasskeyChallenge.id })
    return { challengeId: row.id, expiresAt }
  }

  /**
   * Takes a challenge out of the table, so that nobody can answer it
   * again. One statement on a connection of its own: of two requests
   * that race for it one gets the row, and it is gone before the answer
   * is looked at. A challenge of someone else, of another session, for
   * another purpose or for another scope is not found, and stays.
   */
  async function burnChallenge(
    session: AuthSession,
    input: {
      challengeId: string
      purpose: PasskeyChallengePurpose
      scope: StepUpScope | null
      now: Date
    }
  ) {
    const [row] = await immediateDb
      .delete(authPasskeyChallenge)
      .where(
        and(
          eq(authPasskeyChallenge.id, input.challengeId),
          eq(authPasskeyChallenge.userId, session.user.id),
          eq(authPasskeyChallenge.sessionId, session.id),
          eq(authPasskeyChallenge.purpose, input.purpose),
          sql`${authPasskeyChallenge.scope} is not distinct from ${input.scope}`,
          gt(authPasskeyChallenge.expiresAt, input.now)
        )
      )
      .returning({
        challenge: authPasskeyChallenge.challenge,
        createdAt: authPasskeyChallenge.createdAt,
      })
    return row ?? null
  }

  const countOf = async (executor: Executor, userId: string) => {
    const [row] = await executor
      .select({ value: count() })
      .from(authPasskey)
      .where(eq(authPasskey.userId, userId))
    return row.value
  }

  const ownPasskey = (userId: string, id: string) =>
    and(eq(authPasskey.id, id), eq(authPasskey.userId, userId))

  /** The verified new passkey, or null when the answer does not hold. */
  async function verifyNew(
    response: PasskeyRegistration,
    challenge: string,
    url: string
  ) {
    try {
      if (!hasNoCertificate(response.response.attestationObject)) return null
      const result = await verifyRegistrationResponse({
        response: {
          ...response,
          response: {
            clientDataJSON: response.response.clientDataJSON,
            attestationObject: response.response.attestationObject,
          },
          clientExtensionResults: {},
        },
        expectedChallenge: challenge,
        expectedOrigin: originsFor(url),
        expectedRPID: relyingPartyId,
        requireUserVerification: true,
      })
      if (!result.verified) return null
      // The id is in the answer twice, and only the signed one is stored.
      // WebAuthn allows 1023 bytes, and a longer one would not fit in the
      // index: https://www.w3.org/TR/webauthn-3/#credential-id
      const { id } = result.registrationInfo.credential
      const { length } = isoBase64URL.toBuffer(id)
      if (id !== response.id || length < 1 || length > 1023) return null
      return result.registrationInfo
    } catch {
      // The verifier throws for every check that fails, and for an
      // answer it cannot read. Which one it was is of no use to the
      // person, and telling a caller would help only an attacker.
      return null
    }
  }

  return {
    async has(executor, userId) {
      return (await countOf(executor, userId)) > 0
    },

    async list(executor, userId) {
      const rows = await executor
        .select(viewColumns)
        .from(authPasskey)
        .where(eq(authPasskey.userId, userId))
        .orderBy(asc(authPasskey.createdAt), asc(authPasskey.id))
      return rows.map(viewOf)
    },

    async startEnrolment(executor, session, now) {
      const { user } = session
      if (!(await hasAuthenticator(executor, user.id))) {
        return { ok: false, reason: 'authenticator_required' }
      }
      const known = await credentialsOf(executor, user.id)
      if (known.length >= MAX_PASSKEYS) {
        return { ok: false, reason: 'limit_reached' }
      }
      const options = await generateRegistrationOptions({
        rpName: siteConfig.brand,
        rpID: relyingPartyId,
        userID: userHandle(user.id),
        userName: user.email,
        userDisplayName: user.name,
        attestationType: 'none',
        // The device says so when it holds one of these already
        excludeCredentials: known,
        // A copy: the library writes into it
        authenticatorSelection: { ...PASSKEY_SELECTION },
      })
      const stored = await storeChallenge(executor, session, {
        challenge: options.challenge,
        purpose: 'enrol',
        scope: null,
        now,
      })
      return { ok: true, ...stored, options }
    },

    async enrol(executor, session, { challengeId, response }, { url, now }) {
      const userId = session.user.id
      const used = await burnChallenge(session, {
        challengeId,
        purpose: 'enrol',
        scope: null,
        now,
      })
      if (!used) return { ok: false, reason: 'not_verified' }
      const verified = await verifyNew(response, used.challenge, url)
      if (!verified) return { ok: false, reason: 'not_verified' }

      // Two enrolments of one person take turns, so both cannot be the
      // tenth
      if (!(await lockSession(executor, session))) {
        return { ok: false, reason: 'session_ended' }
      }
      if ((await countOf(executor, userId)) >= MAX_PASSKEYS) {
        return { ok: false, reason: 'limit_reached' }
      }

      const { credential, credentialDeviceType, credentialBackedUp, aaguid } =
        verified
      try {
        // In a savepoint, so a refusal leaves the caller's transaction
        // usable
        const [row] = await executor.transaction((savepoint) =>
          savepoint
            .insert(authPasskey)
            .values({
              id: crypto.randomUUID(),
              name: getAuthenticatorName(aaguid) ?? PASSKEY_DEFAULT_NAME,
              userId,
              credentialID: credential.id,
              // As the plugin writes and reads it
              publicKey: base64.encode(credential.publicKey),
              counter: credential.counter,
              deviceType: credentialDeviceType,
              backedUp: credentialBackedUp,
              transports: readTransports(
                response.response.transports ?? []
              ).join(','),
              createdAt: now,
              aaguid,
            })
            .returning(viewColumns)
        )
        return { ok: true, passkey: viewOf(row) }
      } catch (error) {
        if (isUniqueViolation(error)) {
          return { ok: false, reason: 'already_added' }
        }
        throw error
      }
    },

    async rename(executor, userId, id, name) {
      const [before] = await executor
        .select(viewColumns)
        .from(authPasskey)
        .where(ownPasskey(userId, id))
        .for('update')
      if (!before) return null
      const [after] = await executor
        .update(authPasskey)
        .set({ name })
        .where(ownPasskey(userId, id))
        .returning(viewColumns)
      return { before: viewOf(before), passkey: viewOf(after) }
    },

    async remove(executor, userId, id) {
      const [removed] = await executor
        .delete(authPasskey)
        .where(ownPasskey(userId, id))
        .returning(viewColumns)
      return removed ? viewOf(removed) : null
    },

    async startStepUp(executor, session, { scope, requestDigest }, now) {
      const known = await credentialsOf(executor, session.user.id)
      if (known.length === 0) return null
      const options = await generateAuthenticationOptions({
        challenge: stepUpChallenge(requestDigest),
        rpID: relyingPartyId,
        allowCredentials: known,
        userVerification: PASSKEY_SELECTION.userVerification,
      })
      const stored = await storeChallenge(executor, session, {
        challenge: options.challenge,
        purpose: 'step_up',
        scope,
        now,
      })
      return { ...stored, options }
    },

    async verifyStepUp(session, { challengeId, response }, context) {
      const refused = { ok: false, reason: 'invalid_proof' } as const
      const used = await burnChallenge(session, {
        challengeId,
        purpose: 'step_up',
        scope: context.scope,
        now: context.now,
      })
      // Made for another amount or another payee: used up all the same
      if (!used || !isChallengeFor(used.challenge, context.requestDigest)) {
        return refused
      }

      // Looked up with the user of the session, so someone else's
      // passkey is as unknown as one that was never added
      const [stored] = await context.db
        .select()
        .from(authPasskey)
        .where(
          and(
            eq(authPasskey.credentialID, response.id),
            eq(authPasskey.userId, session.user.id)
          )
        )
        .limit(1)
      if (!stored) return refused

      let newCounter: number
      try {
        const { verified, authenticationInfo } =
          await verifyAuthenticationResponse({
            response: { ...response, clientExtensionResults: {} },
            expectedChallenge: used.challenge,
            expectedOrigin: originsFor(context.url),
            expectedRPID: relyingPartyId,
            credential: {
              id: stored.credentialID,
              publicKey: new Uint8Array(base64.decode(stored.publicKey)),
              counter: stored.counter,
            },
            requireUserVerification: true,
          })
        if (!verified) return refused
        newCounter = authenticationInfo.newCounter
      } catch {
        // As in verifyNew
        return refused
      }

      // Of two step-ups that race with one count, one gets through: the
      // verifier compared it with a copy, and this compares it with the
      // row. It commits at once, since the device has moved on whatever
      // becomes of the request. Sign-in is not held to this: the plugin
      // writes the count it was given, after a check of its copy. A
      // synced passkey always says zero.
      const [counted] = await immediateDb
        .update(authPasskey)
        .set({ counter: newCounter })
        .where(
          and(
            eq(authPasskey.id, stored.id),
            or(
              sql`${authPasskey.counter} < ${newCounter}`,
              and(eq(authPasskey.counter, 0), sql`${newCounter} = 0`)
            )
          )
        )
        .returning({ id: authPasskey.id })
      if (!counted) return refused

      return {
        ok: true,
        evidence: {
          method: 'passkey',
          // When the challenge was made. The answer does not say when
          // the person gave it, so this never claims to be fresher than
          // is known.
          verifiedAt: used.createdAt,
          reference: `webauthn:${challengeId}`,
        },
      }
    },
  }
}

/** Deletes the challenges nobody answered in time. For the daily job. */
export async function purgeExpiredPasskeyChallenges(
  db: Executor,
  now: Date
): Promise<number> {
  const result = await db
    .delete(authPasskeyChallenge)
    .where(lte(authPasskeyChallenge.expiresAt, now))
  return result.rowCount ?? 0
}
