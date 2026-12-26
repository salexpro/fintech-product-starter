import 'server-only'

import { and, eq, lte, sql } from 'drizzle-orm'

import {
  coversOneRequest,
  grantExpiry,
  isEvidenceFresh,
  isSingleUse,
} from '~domain/step-up/policy'
import type { Executor, Tx } from '~server/db/client'
import { stepUpGrants } from '~server/db/schema'

import type { StepUpEvidence, StepUpTarget } from './adapter'

export type StepUpGrant = typeof stepUpGrants.$inferSelect

export type IssueGrantResult =
  | { issued: true; grant: StepUpGrant }
  /** The proof is too old, or dated in the future. */
  | { issued: false; reason: 'stale' }
  /** This proof has already been turned into a grant. */
  | { issued: false; reason: 'replayed' }

// SQLSTATE unique_violation
const UNIQUE_VIOLATION = '23505'

function isReplay(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code, constraint } = current as {
      code?: unknown
      constraint?: unknown
    }
    if (code === UNIQUE_VIOLATION) {
      return constraint === 'step_up_grants_evidence_key'
    }
  }
  return false
}

/**
 * Stops code that forgot to say which request a grant is for, or said it
 * where it means nothing. Nothing is let through or stored on a guess.
 */
function assertTarget({ scope, requestDigest }: StepUpTarget) {
  if (coversOneRequest(scope) !== (requestDigest !== null)) {
    throw new RangeError(
      `A grant for ${scope} ${requestDigest === null ? 'has to name' : 'cannot name'} one request`
    )
  }
}

/**
 * Writes a grant for one scope, from evidence the auth adapter returned.
 * The grant is tied to the user, to the session that verified and, where
 * the scope covers one request, to that request.
 *
 * The window counts from the verification, so evidence that is already
 * too old gives nothing. One proof gives one grant: the unique index on
 * the evidence reference refuses the second.
 */
export async function issueGrant(
  db: Executor,
  input: StepUpTarget & {
    userId: string
    sessionId: string
    evidence: StepUpEvidence
    now: Date
  }
): Promise<IssueGrantResult> {
  const { scope, evidence, now } = input
  assertTarget(input)
  if (!isEvidenceFresh(scope, evidence.verifiedAt, now)) {
    return { issued: false, reason: 'stale' }
  }
  try {
    // In a savepoint, so a refused replay leaves the caller's
    // transaction usable
    const [grant] = await db.transaction((savepoint) =>
      savepoint
        .insert(stepUpGrants)
        .values({
          userId: input.userId,
          sessionId: input.sessionId,
          scope,
          requestDigest: input.requestDigest,
          method: evidence.method,
          verifiedAt: evidence.verifiedAt,
          expiresAt: grantExpiry(scope, evidence.verifiedAt),
          singleUse: isSingleUse(scope),
          evidenceRef: evidence.reference ?? null,
          createdAt: now,
        })
        .returning()
    )
    return { issued: true, grant }
  } catch (error) {
    if (isReplay(error)) return { issued: false, reason: 'replayed' }
    throw error
  }
}

/**
 * Finds a grant that lets this session through, and spends it when the
 * scope is single use. Returns null when there is none.
 *
 * Where the scope covers one request, only a grant with the digest of this
 * very request is found. One for another amount or another payee is not
 * looked at, not spent, and still good for the request it was given for.
 *
 * Spending happens in the caller's transaction. The row is locked, so
 * of two requests that race for one single-use grant the second waits.
 * If the first commits, the second finds the grant spent and gets
 * nothing. If the first rolls back, the grant was never spent and the
 * second takes it.
 */
export async function redeemGrant(
  tx: Tx,
  input: StepUpTarget & { userId: string; sessionId: string; now: Date }
): Promise<StepUpGrant | null> {
  const { userId, sessionId, scope, requestDigest, now } = input
  assertTarget(input)
  const usable = and(
    eq(stepUpGrants.userId, userId),
    eq(stepUpGrants.sessionId, sessionId),
    eq(stepUpGrants.scope, scope),
    requestDigest === null
      ? undefined
      : eq(stepUpGrants.requestDigest, requestDigest),
    sql`${stepUpGrants.expiresAt} > ${now}`,
    sql`${stepUpGrants.consumedAt} is null`
  )

  if (!isSingleUse(scope)) {
    const [grant] = await tx
      .select()
      .from(stepUpGrants)
      .where(usable)
      .orderBy(sql`${stepUpGrants.expiresAt} desc`)
      .limit(1)
    return grant ?? null
  }

  const [candidate] = await tx
    .select({ id: stepUpGrants.id })
    .from(stepUpGrants)
    .where(usable)
    .orderBy(sql`${stepUpGrants.expiresAt} desc`)
    .limit(1)
    .for('update')
  if (!candidate) return null

  const [spent] = await tx
    .update(stepUpGrants)
    .set({ consumedAt: now })
    .where(
      and(
        eq(stepUpGrants.id, candidate.id),
        sql`${stepUpGrants.consumedAt} is null`
      )
    )
    .returning()
  return spent ?? null
}

/**
 * Deletes grants that expired more than a day ago and returns how many
 * went. The day keeps a spent or expired grant around long enough to
 * answer "what let this request through". Run it from a scheduled job.
 */
export async function purgeExpiredGrants(
  db: Executor,
  now: Date = new Date()
): Promise<number> {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000)
  const result = await db
    .delete(stepUpGrants)
    .where(lte(stepUpGrants.expiresAt, cutoff))
  return result.rowCount ?? 0
}
