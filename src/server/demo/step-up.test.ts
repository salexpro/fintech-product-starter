import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import type { AuthSession } from '~server/auth/adapter'

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { demoStepUpEvidence } from './step-up'

const riley = PERSONAS.find((persona) => persona.key === 'riley')!
const sessionOf = (userId: string, id = 'session_1') =>
  ({
    id,
    expiresAt: new Date(),
    user: { id: userId, email: 'x', name: 'x', twoFactorEnabled: true },
  }) as AuthSession
const evidence = {
  method: 'totp' as const,
  verifiedAt: new Date(),
  reference: 'totp:58000000',
}

beforeEach(() => {
  demo.on = true
})

describe('demoStepUpEvidence', () => {
  it('keeps the proof of a demo person per session in demo mode', () => {
    expect(demoStepUpEvidence(evidence, sessionOf(riley.id)).reference).toBe(
      'totp:58000000:session:session_1'
    )
    expect(
      demoStepUpEvidence(evidence, sessionOf(riley.id, 'session_2')).reference
    ).toBe('totp:58000000:session:session_2')
  })

  it('leaves anyone else as before', () => {
    expect(demoStepUpEvidence(evidence, sessionOf('visitor_1'))).toBe(evidence)
  })

  it('leaves a demo person as before outside demo mode', () => {
    demo.on = false
    expect(demoStepUpEvidence(evidence, sessionOf(riley.id))).toBe(evidence)
  })

  it('leaves a proof with no reference as it is', () => {
    const none = { method: evidence.method, verifiedAt: evidence.verifiedAt }
    expect(demoStepUpEvidence(none, sessionOf(riley.id))).toBe(none)
  })
})
