import 'server-only'

import { and, eq } from 'drizzle-orm'

import { isDemoPersonaId } from '~domain/demo/person-fixed'
import type { AuthSession, StepUpEvidence } from '~server/auth/adapter'
import { totpStep } from '~server/auth/better-auth/totp'
import type { Executor } from '~server/db/client'
import { stepUpGrants } from '~server/db/schema'

import { demoMode } from './mode'

/**
 * A step-up code works once: the grant keeps what the proof was, such
 * as the time step of the code, under a unique index per user. Every
 * visitor who picks a demo person is that same user, so a script in one
 * session could spend each code before the other visitors type it.
 *
 * In demo mode, for a demo person only, the proof is kept per session:
 * a code still works once in each session, and one visitor cannot spend
 * another's. Anyone else, and everyone outside demo mode, is as before.
 */
export function demoStepUpEvidence(
  evidence: StepUpEvidence,
  session: AuthSession
): StepUpEvidence {
  if (!evidence.reference) return evidence
  if (!demoMode() || !isDemoPersonaId(session.user.id)) return evidence
  return {
    ...evidence,
    reference: `${evidence.reference}:session:${session.id}`,
  }
}

/**
 * Whether this session has used the code of this moment. The demo's
 * authenticator then offers the next one, instead of one that would be
 * refused.
 */
export async function isDemoCodeUsed(
  db: Executor,
  session: AuthSession,
  now: Date
): Promise<boolean> {
  const { reference } = demoStepUpEvidence(
    // The reference the adapter gives a code: the time step it is for
    { method: 'totp', verifiedAt: now, reference: `totp:${totpStep(now)}` },
    session
  )
  const [used] = await db
    .select({ id: stepUpGrants.id })
    .from(stepUpGrants)
    .where(
      and(
        eq(stepUpGrants.userId, session.user.id),
        eq(stepUpGrants.method, 'totp'),
        eq(stepUpGrants.evidenceRef, reference!)
      )
    )
    .limit(1)
  return used !== undefined
}
