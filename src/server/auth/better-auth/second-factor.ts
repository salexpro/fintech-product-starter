import 'server-only'

import { createOTP } from '@better-auth/utils/otp'
import {
  generateRandomString,
  symmetricDecrypt,
  symmetricEncrypt,
} from 'better-auth/crypto'
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm'

import type { Db, Executor, Tx } from '~server/db/client'
import {
  authPasskey,
  authRecoveredSession,
  authTwoFactor,
  authUser,
} from '~server/db/schema'

import type { AuthSession } from '../adapter'
import type {
  AuthenticatorKey,
  ConfirmAuthenticatorResult,
} from '../recovery-auth'
import type { BetterAuth } from './auth'
import { endBackupCodes, makeBackupCodes } from './backup-codes'
import { ofSession } from './recovered-session'
import {
  decodeStoredSecret,
  matchTotp,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
} from './totp'

/**
 * The authenticator app of a person: which one it is, how often a code may
 * be tried, and changing to another one.
 *
 * Better Auth starts the first setup and checks codes at sign-in. It cannot
 * change to another app: with a confirmed one it refuses, and the only way
 * would be to take the old one away first and leave the account with a
 * password alone. Here the old one works until the new one has given its
 * first code.
 */

/** Wrong codes in a row, and how long they lock the second factor. Better Auth's own numbers. */
const TRIES_IN_A_ROW = 10
const LOCK_MS = 15 * 60_000

/** The user's confirmed authenticator secret, still encrypted. */
export async function confirmedSecret(
  db: Executor,
  userId: string
): Promise<string | null> {
  const [row] = await db
    .select({ secret: authTwoFactor.secret })
    .from(authTwoFactor)
    .innerJoin(authUser, eq(authUser.id, authTwoFactor.userId))
    .where(
      and(
        eq(authTwoFactor.userId, userId),
        // An enrolment that was started but never confirmed does not
        // count: nobody has shown they hold that secret.
        eq(authTwoFactor.verified, true),
        eq(authUser.twoFactorEnabled, true)
      )
    )
    .limit(1)
  return row?.secret ?? null
}

/** The time step of a code that an authenticator with this secret shows. */
export async function matchStored(
  auth: BetterAuth,
  encrypted: string,
  code: string,
  now: Date
): Promise<number | null> {
  const { secretConfig } = await auth.$context
  const secret = await symmetricDecrypt({ key: secretConfig, data: encrypted })
  return matchTotp(decodeStoredSecret(secret), code, now)
}

/**
 * Counts a try at the second factor, before anybody looks whether it is
 * right, and says whether there may be one. The count is the one of the
 * sign-in form, so there is no second place to go on guessing.
 *
 * On a connection of its own, which commits at once: a wrong code rolls the
 * request back, and must count all the same. It waits for a recovery of this
 * person that has found a code right, and that one needs nothing more from
 * this pool. So whoever asks must hold no row of the person yet, or the two
 * wait for each other (lock in recovery-auth.ts).
 */
export async function countTry(
  immediateDb: Db,
  userId: string,
  now: Date
): Promise<boolean> {
  const { failedVerificationCount: failed, lockedUntil } = authTwoFactor
  // A lock that is over starts the count again
  const tries = sql`case when ${lockedUntil} is null then ${failed} + 1 else 1 end`
  const counted = await immediateDb
    .update(authTwoFactor)
    .set({
      failedVerificationCount: tries,
      lockedUntil: sql`case when ${tries} >= ${TRIES_IN_A_ROW} then ${new Date(now.getTime() + LOCK_MS)}::timestamptz end`,
    })
    .where(
      and(
        eq(authTwoFactor.userId, userId),
        or(isNull(lockedUntil), lte(lockedUntil, now))
      )
    )
    .returning({ id: authTwoFactor.id })
  return counted.length > 0
}

/** A right code ends the count. */
export async function clearTries(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(authTwoFactor)
    .set({ failedVerificationCount: 0, lockedUntil: null })
    .where(eq(authTwoFactor.userId, userId))
}

/**
 * Starts setting up another authenticator, in a session that began with a
 * backup code a short while ago. Null in any other. The one the person has
 * goes on working.
 */
export async function startOtherAuthenticator(
  auth: BetterAuth,
  tx: Tx,
  session: AuthSession,
  now: Date
): Promise<AuthenticatorKey | null> {
  const { secretConfig, appName } = await auth.$context
  const secret = generateRandomString(32)
  const started = await tx
    .update(authRecoveredSession)
    .set({
      newSecret: await symmetricEncrypt({ key: secretConfig, data: secret }),
    })
    .where(ofSession(session.id, now))
    .returning({ id: authRecoveredSession.sessionId })
  if (started.length === 0) return null
  const uri = createOTP(secret, {
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  }).url(appName, session.user.email)
  return { uri, manualKey: new URL(uri).searchParams.get('secret') ?? '' }
}

/**
 * Whether the app of this person is on and their session has no other to set
 * up. That is how it is after a first code whose answer got lost on the way.
 * It goes by what is there and not by the code that came with the question,
 * or this would be a place to try codes that no limit of step-up knows of.
 */
async function hasNothingLeftToSetUp(
  tx: Tx,
  session: AuthSession
): Promise<boolean> {
  // There while the hour of the session runs, and after it too
  const [mayStill] = await tx
    .select({ id: authRecoveredSession.sessionId })
    .from(authRecoveredSession)
    .where(eq(authRecoveredSession.sessionId, session.id))
  if (mayStill) return false
  return (await confirmedSecret(tx, session.user.id)) !== null
}

/**
 * Turns on the authenticator whose setup this person started, once it gave
 * the right code, and makes its backup codes.
 *
 * One that takes the place of a lost one also ends what was on the lost
 * phone: the old secret, the old codes and every passkey. Whoever has the
 * phone can do nothing with it any more.
 */
export async function confirmAuthenticator(
  auth: BetterAuth,
  tx: Tx,
  session: AuthSession,
  code: string,
  now: Date
): Promise<ConfirmAuthenticatorResult> {
  const userId = session.user.id
  const [other] = await tx
    .select({ secret: authRecoveredSession.newSecret })
    .from(authRecoveredSession)
    .where(ofSession(session.id, now))
    .for('update')
  const [first] = other
    ? []
    : await tx
        .select({ secret: authTwoFactor.secret })
        .from(authTwoFactor)
        .where(
          and(
            eq(authTwoFactor.userId, userId),
            eq(authTwoFactor.verified, false)
          )
        )
        .limit(1)
        .for('update')
  const secret = other?.secret ?? first?.secret
  if (!secret) {
    const isOn = await hasNothingLeftToSetUp(tx, session)
    return { ok: false, reason: isOn ? 'already_on' : 'not_started' }
  }
  if ((await matchStored(auth, secret, code, now)) === null) {
    return { ok: false, reason: 'wrong_code' }
  }

  if (other) {
    await tx.delete(authPasskey).where(eq(authPasskey.userId, userId))
    await tx
      .delete(authRecoveredSession)
      .where(eq(authRecoveredSession.sessionId, session.id))
  }
  const { secretConfig } = await auth.$context
  await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, userId))
  await tx.insert(authTwoFactor).values({
    id: `${userId}:totp`,
    userId,
    secret,
    // The plugin's own list, which stays empty (backup-codes.ts)
    backupCodes: await symmetricEncrypt({ key: secretConfig, data: '[]' }),
    verified: true,
  })
  await tx
    .update(authUser)
    .set({ twoFactorEnabled: true, updatedAt: now })
    .where(eq(authUser.id, userId))
  return {
    ok: true,
    isReplacement: Boolean(other),
    backupCodes: await makeBackupCodes(tx, userId, now),
  }
}

/**
 * Takes the whole second factor of a person away: the authenticator, the
 * backup codes and the passkeys. They sign in with their password alone
 * after that, and set up a new app before anything that asks for a code.
 */
export async function removeSecondFactor(
  tx: Tx,
  userId: string,
  now: Date
): Promise<{ passkeys: number }> {
  await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, userId))
  await endBackupCodes(tx, userId)
  const passkeys = await tx
    .delete(authPasskey)
    .where(eq(authPasskey.userId, userId))
    .returning({ id: authPasskey.id })
  await tx
    .update(authUser)
    .set({ twoFactorEnabled: false, updatedAt: now })
    .where(eq(authUser.id, userId))
  return { passkeys: passkeys.length }
}
