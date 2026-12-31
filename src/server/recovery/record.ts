import 'server-only'

import { eq } from 'drizzle-orm'

import type { ApprovedRequest } from '~domain/approvals/request'
import { recoveryRecordedEvent } from '~domain/recovery/events'
import { recoveryHoldEnds, type RecoveryKind } from '~domain/recovery/recovery'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import type { RecoveryAuth } from '~server/auth/recovery-auth'
import { capLockWaits, LONG_LOCK_WAIT_MS, type Tx } from '~server/db/client'
import { accountRecoveries, customers } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'

/**
 * What every way back into an account has in common, whoever opened it:
 * nothing leaves for a day, every session from before ends, the owner is
 * told, and the audit log keeps it. All in the transaction of the step
 * itself, so there is no session after a recovery without its hold
 * (docs/adr/0027-recovery-opens-the-door-not-the-safe.md).
 */

/**
 * Takes the customer's row and then the person's, until the transaction ends.
 * Call it before anything of the person changes, and after everything that
 * commits at once (getImmediateDb).
 *
 * The customer's row makes this wait for a payment that is being handed to a
 * bank, and the next one wait for the hold, as a freeze does
 * (src/server/customers/standing.ts).
 */
export async function lockPerson(
  tx: Tx,
  recovery: RecoveryAuth | null,
  userId: string
): Promise<void> {
  // Their try is counted already, so to give up early would use it for nothing
  await capLockWaits(tx, LONG_LOCK_WAIT_MS)
  await tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.userId, userId))
    .for('no key update')
  // A hosted provider keeps the person on its own side
  await recovery?.lock(tx, userId)
}

/**
 * Ends every session of the person, and with it what a code let through in
 * one: a grant is good for one session. The grants themselves stay, since they
 * also say which codes were used.
 */
export const endSessionsOf = (
  tx: Tx,
  auth: AuthAdapter,
  userId: string
): Promise<number> => auth.sessions.revokeAll(tx, userId)

export interface RecoveryStep {
  kind: RecoveryKind
  user: { id: string; email: string }
  now: Date
  requestId: string
  /** The member of staff who did it, when the person did not. */
  staff?: { actorId: string; approved: ApprovedRequest }
  /** What else the audit log should say. Never a code or a link. */
  detail?: Record<string, unknown>
}

/** Writes a step of a recovery down, and answers until when nothing leaves. */
export async function recordRecovery(
  tx: Tx,
  step: RecoveryStep
): Promise<Date> {
  const { kind, user, now, staff } = step
  const holdsUntil = recoveryHoldEnds(now, getRouteRuntime().recoveryHoldHours)
  const [recovery] = await tx
    .insert(accountRecoveries)
    .values({ userId: user.id, kind, email: user.email, at: now, holdsUntil })
    .returning({ id: accountRecoveries.id })
  await append(tx, recoveryRecordedEvent(recovery.id))
  await writeAudit(tx, {
    actor: staff
      ? { type: 'operator', id: staff.actorId }
      : { type: 'user', id: user.id },
    action: 'auth.account.recovered',
    entity: { type: 'user', id: user.id },
    severity: 'high',
    trigger: 'api',
    requestId: step.requestId,
    after: {
      kind,
      nothingLeavesUntil: holdsUntil,
      ...step.detail,
      ...staff?.approved,
    },
  })
  return holdsUntil
}
