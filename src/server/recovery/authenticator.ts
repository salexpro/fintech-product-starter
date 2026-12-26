import 'server-only'

import { and, eq } from 'drizzle-orm'

import { codesMadeEvent } from '~domain/recovery/events'
import {
  NEW_APP_MINUTES,
  RECOVERY_ERROR_CODES,
} from '~domain/recovery/recovery'
import type { AuthAdapter, AuthSession } from '~server/auth/adapter'
import type { AuthenticatorKey } from '~server/auth/recovery-auth'
import type { Executor, Tx } from '~server/db/client'
import { accountRecoveries } from '~server/db/schema'
import type { RouteAuditEntry } from '~server/http/define-route'
import { ApiProblem, notSignedIn } from '~server/http/problem'
import { append } from '~server/outbox/append'

import { requireRecovery, wrongCode } from './problems'
import { lockPerson, recordRecovery } from './record'

/**
 * Starts the setup of another authenticator app, for somebody who came in
 * with a backup code. The old one works until the new one has given its
 * first code, so an account is never left with a password alone.
 */
export async function startOtherAuthenticator(
  tx: Tx,
  { auth, session, now }: { auth: AuthAdapter; session: AuthSession; now: Date }
): Promise<AuthenticatorKey> {
  const { authenticator } = requireRecovery(auth)
  const key = await authenticator.startOther(tx, session, now)
  if (key) return key
  throw new ApiProblem({
    status: 409,
    code: RECOVERY_ERROR_CODES.not_recovered,
    detail: `You cannot set up another app here. If you have just set one up, it is on. For another one, sign in with a backup code: you then have ${NEW_APP_MINUTES} minutes.`,
  })
}

/**
 * Whether staff ever took the second factor of this person away. Nothing
 * else takes an app from an account, so with this the next one that is set
 * up is in the place of the one that went.
 */
export async function wasSecondFactorRemoved(
  db: Executor,
  userId: string
): Promise<boolean> {
  const rows = await db
    .select({ id: accountRecoveries.id })
    .from(accountRecoveries)
    .where(
      and(
        eq(accountRecoveries.userId, userId),
        eq(accountRecoveries.kind, 'second_factor_removed')
      )
    )
    .limit(1)
  return rows.length > 0
}

/** What a person gets for the first code of a new app. */
export interface AuthenticatorSetUp {
  backupCodes: string[]
  /** Until when nothing leaves, when the app took the place of another. */
  holdsUntil: Date | null
}

/**
 * Turns an authenticator app on with its first code, and hands out the
 * backup codes for it, once.
 *
 * The first app of an account changes nothing else. One that takes the place
 * of another is a step of a recovery: the day in which nothing leaves begins
 * again, the owner is told, and every other session ends.
 *
 * - After a backup code: whoever has the lost phone may have signed in with
 *   it a minute ago.
 * - After staff took the last one away: since then the password alone was
 *   enough, so this may be somebody else who has it.
 */
export async function confirmAuthenticator(
  tx: Tx,
  input: {
    auth: AuthAdapter
    session: AuthSession
    code: string
    now: Date
    requestId: string
    audit: (entry: RouteAuditEntry) => Promise<unknown>
  }
): Promise<AuthenticatorSetUp> {
  const { auth, session, code, now, requestId, audit } = input
  const recovery = requireRecovery(auth)
  const { user } = session
  await lockPerson(tx, recovery, user.id)
  if (!(await recovery.lockSession(tx, session))) throw notSignedIn()
  const result = await recovery.authenticator.confirm(tx, session, code, now)
  if (!result.ok) {
    if (result.reason === 'wrong_code') throw wrongCode('totp')
    throw result.reason === 'already_on'
      ? new ApiProblem({
          status: 409,
          code: RECOVERY_ERROR_CODES.already_on,
          detail:
            'Your authenticator app is on already. If you did not get its backup codes, make new ones with a code of the app.',
        })
      : new ApiProblem({
          status: 409,
          code: RECOVERY_ERROR_CODES.setup_not_started,
          detail: 'Start again: this setup is over.',
        })
  }
  const { backupCodes } = result
  const isReplacement =
    result.isReplacement || (await wasSecondFactorRemoved(tx, user.id))
  if (!isReplacement) {
    await audit({
      action: 'auth.authenticator.added',
      entity: { type: 'user', id: user.id },
      severity: 'medium',
    })
    return { backupCodes, holdsUntil: null }
  }
  const sessionsEnded = await auth.sessions.revokeOthers(tx, session)
  const holdsUntil = await recordRecovery(tx, {
    kind: 'new_authenticator',
    user,
    now,
    requestId,
    detail: { sessionId: session.id, sessionsEnded },
  })
  return { backupCodes, holdsUntil }
}

/**
 * New backup codes for a person who proved it is them. They end the old, and
 * the owner is told: with the password, one of them stands in for the phone.
 */
export async function renewBackupCodes(
  tx: Tx,
  input: {
    auth: AuthAdapter
    session: AuthSession
    now: Date
    audit: (entry: RouteAuditEntry) => Promise<unknown>
  }
): Promise<string[]> {
  const { auth, session, now, audit } = input
  const recovery = requireRecovery(auth)
  const { user } = session
  if (!user.twoFactorEnabled) {
    throw new ApiProblem({
      status: 409,
      code: RECOVERY_ERROR_CODES.no_authenticator,
      detail: 'Set up an authenticator app first.',
    })
  }
  if (!(await recovery.lockSession(tx, session))) throw notSignedIn()
  const before = await recovery.backupCodes.of(tx, user.id)
  const codes = await recovery.backupCodes.make(tx, user.id, now)
  await append(
    tx,
    codesMadeEvent(crypto.randomUUID(), { userId: user.id, at: now })
  )
  await audit({
    action: 'auth.backup_codes.made',
    entity: { type: 'user', id: user.id },
    severity: 'medium',
    before: { left: before?.left ?? 0 },
    after: { left: codes.length },
  })
  return codes
}
