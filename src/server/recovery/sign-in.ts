import 'server-only'

import type { AuthAdapter } from '~server/auth/adapter'
import type { NewSession } from '~server/auth/recovery-auth'
import type { Tx } from '~server/db/client'
import type { RouteAuditEntry } from '~server/http/define-route'

import {
  lockedForNow,
  requireRecovery,
  signInAgain,
  wrongCode,
} from './problems'
import { endSessionsOf, lockPerson, recordRecovery } from './record'

/** Records a refusal where the rollback cannot reach it. */
export type AuditNow = (entry: RouteAuditEntry) => Promise<unknown>

/** What a wrong second factor leaves in the audit log. */
export const failedTry = (
  userId: string,
  after: Record<string, unknown>
): RouteAuditEntry => ({
  action: 'auth.recovery.failed',
  entity: { type: 'user', id: userId },
  severity: 'medium',
  after,
})

/** A person who is back in, and what goes with it. */
export interface BackIn {
  session: NewSession
  /** Until when nothing leaves the account. */
  holdsUntil: Date
  /**
   * Whether a backup code let them in. They have to set up another app, and
   * this session may do it without a code of the old one.
   */
  isWithoutApp: boolean
  /** How many backup codes still work. */
  codesLeft: number
}

/**
 * Signs somebody in who gave the right password and has a backup code
 * instead of the app's.
 *
 * In one transaction: the code and the waiting sign-in are used up, every
 * session from before ends, nothing leaves for a day, the owner is told, and
 * a new session begins. If any of it fails, the code is still good.
 */
export async function signInWithBackupCode(
  tx: Tx,
  input: {
    auth: AuthAdapter
    headers: Headers
    code: string
    now: Date
    requestId: string
    auditNow: AuditNow
  }
): Promise<BackIn> {
  const { auth, headers, code, now, requestId, auditNow } = input
  const recovery = requireRecovery(auth)
  const waiting = await recovery.waitingSignIn.find(tx, headers, now)
  if (!waiting) throw signInAgain()
  const { id: waitingId, userId } = waiting
  if (!(await recovery.countTry(userId, now))) throw lockedForNow()

  await lockPerson(tx, recovery, userId)
  // Another way back in may have ended it since it was found
  if (!(await recovery.waitingSignIn.spend(tx, waitingId, now))) {
    throw signInAgain()
  }
  const method = 'backup_code'
  if (!(await recovery.check(tx, userId, { method, code }, now))) {
    await auditNow(failedTry(userId, { method, at: 'sign_in' }))
    throw wrongCode(method)
  }
  const user = await auth.users.find(tx, userId)
  if (!user) throw signInAgain()

  const sessionsEnded = await endSessionsOf(tx, auth, userId)
  const session = await recovery.openSession(tx, {
    userId,
    headers,
    mayChangeAuthenticator: true,
    now,
  })
  const codesLeft = (await recovery.backupCodes.of(tx, userId))?.left ?? 0
  const holdsUntil = await recordRecovery(tx, {
    kind: 'backup_code',
    user,
    now,
    requestId,
    detail: { sessionId: session.id, sessionsEnded, codesLeft },
  })
  return { session, holdsUntil, isWithoutApp: true, codesLeft }
}
