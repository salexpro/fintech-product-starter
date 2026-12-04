import 'server-only'

import { isDemoPersonaId } from '~domain/demo/person-fixed'
import type { AuthSession, StepUpEvidence } from '~server/auth/adapter'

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
