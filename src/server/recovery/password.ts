import 'server-only'

import { passwordAskedEvent } from '~domain/recovery/events'
import { RECOVERY_ERROR_CODES } from '~domain/recovery/recovery'
import type { AuthAdapter } from '~server/auth/adapter'
import type { RecoveryProof } from '~server/auth/recovery-auth'
import type { Executor, Tx } from '~server/db/client'
import { ApiProblem } from '~server/http/problem'
import { append } from '~server/outbox/append'

import { linkNotGood, requireRecovery, wrongCode } from './problems'
import { endSessionsOf, lockPerson, recordRecovery } from './record'
import { failedTry, type AuditNow, type BackIn } from './sign-in'

/**
 * A new password, for somebody who forgot theirs.
 *
 * Whoever asks learns nothing about who has an account. The request writes
 * down the address and one event, the same for every address, and looks
 * nobody up. So there is no difference to see, and none to measure either.
 * The rest happens in the background (handlers.ts).
 */
export async function askForNewPassword(
  tx: Tx,
  input: { auth: AuthAdapter; email: string; now: Date }
): Promise<void> {
  const { requestId } = await requireRecovery(input.auth).password.ask(
    tx,
    input.email,
    input.now
  )
  await append(tx, passwordAskedEvent(requestId))
}

/** What a link still needs, for the page it opens. It uses nothing up. */
export async function readPasswordLink(
  db: Executor,
  input: { auth: AuthAdapter; token: string; now: Date }
): Promise<{ hasSecondFactor: boolean }> {
  const { auth, token, now } = input
  const userId = await requireRecovery(auth).password.ownerOf(db, token, now)
  const user = userId && (await auth.users.find(db, userId))
  if (!user) throw linkNotGood()
  return { hasSecondFactor: user.twoFactorEnabled }
}

/**
 * Sets a new password for whoever holds a link, and their second factor when
 * the account has one, and signs them in.
 *
 * - The link alone changes nothing where there is a second factor. Whoever
 *   reads the mail of a customer has the link too.
 * - A wrong code counts for the link, which is worth nothing after five.
 *   The count of the sign-in is left out, and so is its lock. Whoever knows
 *   the password can lock the second factor there for as long as they like,
 *   and a new password is what ends that.
 * - The link is used up with every other link of the person, in the
 *   transaction that sets the password. If that fails, it is still good.
 */
export async function setNewPassword(
  tx: Tx,
  input: {
    auth: AuthAdapter
    token: string
    password: string
    proof: RecoveryProof | undefined
    headers: Headers
    now: Date
    requestId: string
    auditNow: AuditNow
  }
): Promise<BackIn> {
  const { auth, token, proof, headers, now, requestId, auditNow } = input
  const recovery = requireRecovery(auth)
  const userId = await recovery.password.ownerOf(tx, token, now)
  const user = userId && (await auth.users.find(tx, userId))
  if (!user) throw linkNotGood()

  if (user.twoFactorEnabled) {
    if (!proof) {
      throw new ApiProblem({
        status: 422,
        code: RECOVERY_ERROR_CODES.code_required,
        detail: 'Enter a code from your authenticator app, or a backup code.',
        errors: [{ path: 'proof', message: 'Enter a code.' }],
      })
    }
    // Before any row is locked, and before the hash, which is slow
    if (!(await recovery.password.countTry(token, now))) throw linkNotGood()
  }
  const hash = await recovery.password.hash(input.password)

  await lockPerson(tx, recovery, userId)
  // Asked again under the lock. Staff may have taken the second factor away
  // meanwhile, or the person may have set one up
  const current = await auth.users.find(tx, userId)
  if (current?.twoFactorEnabled !== user.twoFactorEnabled) throw linkNotGood()
  if (
    user.twoFactorEnabled &&
    proof &&
    !(await recovery.check(tx, userId, proof, now))
  ) {
    await auditNow(
      failedTry(userId, { method: proof.method, at: 'new_password' })
    )
    throw wrongCode(proof.method)
  }
  if (!(await recovery.password.spend(tx, token, now))) throw linkNotGood()
  await recovery.password.set(tx, userId, hash, now)

  const sessionsEnded = await endSessionsOf(tx, auth, userId)
  const isWithoutApp = proof?.method === 'backup_code' && user.twoFactorEnabled
  const session = await recovery.openSession(tx, {
    userId,
    headers,
    mayChangeAuthenticator: isWithoutApp,
    now,
  })
  const codesLeft = (await recovery.backupCodes.of(tx, userId))?.left ?? 0
  const holdsUntil = await recordRecovery(tx, {
    kind: 'new_password',
    user,
    now,
    requestId,
    detail: {
      provenBy: user.twoFactorEnabled ? (proof?.method ?? null) : null,
      sessionId: session.id,
      sessionsEnded,
    },
  })
  return { session, holdsUntil, isWithoutApp, codesLeft }
}
