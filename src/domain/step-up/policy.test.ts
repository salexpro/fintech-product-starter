import { describe, expect, it } from 'vitest'

import {
  coversOneRequest,
  grantExpiry,
  isEvidenceFresh,
  isGrantUsable,
  isSingleUse,
  isStepUpMethod,
  isStepUpScope,
  STEP_UP_POLICY,
  STEP_UP_SCOPE_LABELS,
  STEP_UP_SCOPES,
  type GrantState,
  type StepUpCovers,
  type StepUpScope,
} from './policy'

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, seconds))

describe('the step-up policy', () => {
  it('has a rule and a label for every scope', () => {
    expect(Object.keys(STEP_UP_POLICY).sort()).toEqual(
      [...STEP_UP_SCOPES].sort()
    )
    expect(Object.keys(STEP_UP_SCOPE_LABELS).sort()).toEqual(
      [...STEP_UP_SCOPES].sort()
    )
  })

  // The table of docs/step-up.md, spelled out. A scope that is new has to
  // be written down here too, so that somebody decides what a code for it
  // is good for.
  const table: Record<StepUpScope, [number, StepUpCovers]> = {
    'withdrawal:create': [300, 'request'],
    'destination:add': [300, 'request'],
    'api_key:create': [300, 'window'],
    'api_key:rotate': [300, 'window'],
    'security:change': [600, 'window'],
    'ops:hold:release': [300, 'request'],
    'ops:role:assign': [300, 'request'],
    'ops:outbox:switch': [600, 'window'],
    'ops:transfer:resolve': [300, 'request'],
    'ops:order:resolve': [300, 'request'],
    'ops:recon:resolve': [600, 'window'],
    'ops:outbox:requeue': [300, 'request'],
    'webhook:manage': [300, 'window'],
    'passkey:add': [300, 'write'],
    'ops:travel-rule:approve': [300, 'request'],
    'ops:approval:decide': [300, 'request'],
    'ops:limits:change': [300, 'request'],
    'ops:customer:freeze': [300, 'request'],
    'ops:customer:unfreeze': [300, 'request'],
    'backup_codes:renew': [300, 'write'],
    'ops:second-factor:remove': [300, 'request'],
  }

  it.each(STEP_UP_SCOPES)(
    'gives %s the window and the reach it has',
    (scope) => {
      const [windowSeconds, covers] = table[scope]
      expect(STEP_UP_POLICY[scope]).toEqual({ windowSeconds, covers })
      expect(coversOneRequest(scope)).toBe(covers === 'request')
      // What is for one thing is gone after it
      expect(isSingleUse(scope)).toBe(covers !== 'window')
    }
  )

  it('keeps every window short', () => {
    for (const scope of STEP_UP_SCOPES) {
      const { windowSeconds } = STEP_UP_POLICY[scope]
      expect(windowSeconds).toBeGreaterThan(0)
      expect(windowSeconds).toBeLessThanOrEqual(600)
    }
  })

  it('gives each scope a short label in plain words', () => {
    for (const scope of STEP_UP_SCOPES) {
      const label = STEP_UP_SCOPE_LABELS[scope]
      // Read after "Verify it is you to", so it starts in lower case
      // and has no full stop
      expect(label, scope).toMatch(/^[a-z][A-Za-z ]+[a-z]$/)
      expect(label.length, scope).toBeLessThan(40)
    }
  })

  it('tells scopes and methods from other strings', () => {
    expect(isStepUpScope('security:change')).toBe(true)
    expect(isStepUpScope('security:*')).toBe(false)
    expect(isStepUpScope(undefined)).toBe(false)
    expect(isStepUpMethod('totp')).toBe(true)
    expect(isStepUpMethod('passkey')).toBe(true)
    expect(isStepUpMethod('sms')).toBe(false)
  })
})

describe('grantExpiry', () => {
  it('counts the window from the verification', () => {
    expect(grantExpiry('withdrawal:create', at(0))).toEqual(at(300))
    expect(grantExpiry('security:change', at(0))).toEqual(at(600))
  })
})

describe('isGrantUsable', () => {
  const THIS = 'a'.repeat(64)
  const OTHER = 'b'.repeat(64)
  const grant = (overrides: Partial<GrantState> = {}): GrantState => ({
    scope: 'security:change',
    requestDigest: null,
    expiresAt: at(600),
    consumedAt: null,
    ...overrides,
  })
  const settings = { scope: 'security:change', digest: THIS } as const
  const payment = { scope: 'withdrawal:create', digest: THIS } as const

  it('accepts a live grant for the scope', () => {
    expect(isGrantUsable(grant(), settings, at(599))).toBe(true)
  })

  it('refuses a grant at and after its expiry', () => {
    expect(isGrantUsable(grant(), settings, at(600))).toBe(false)
    expect(isGrantUsable(grant(), settings, at(601))).toBe(false)
  })

  it('refuses a grant for another scope', () => {
    for (const scope of STEP_UP_SCOPES) {
      expect(
        isGrantUsable(
          grant({ requestDigest: THIS }),
          { scope, digest: THIS },
          at(1)
        ),
        scope
      ).toBe(scope === 'security:change')
    }
  })

  it('refuses a grant that was asked for another request, wherever a code is for one', () => {
    for (const scope of STEP_UP_SCOPES) {
      const forAnother = grant({ scope, requestDigest: OTHER })
      expect(
        isGrantUsable(forAnother, { scope, digest: THIS }, at(1)),
        scope
      ).toBe(!coversOneRequest(scope))
    }
  })

  it('refuses a grant that does not say what it is for, where it has to', () => {
    // As the version before this rule wrote them
    const silent = grant({ scope: 'withdrawal:create', requestDigest: null })
    expect(isGrantUsable(silent, payment, at(1))).toBe(false)
  })

  it('refuses a grant that was spent', () => {
    for (const scope of STEP_UP_SCOPES.filter(isSingleUse)) {
      const fresh = grant({ scope, requestDigest: THIS })
      const request = { scope, digest: THIS }
      expect(isGrantUsable(fresh, request, at(11)), scope).toBe(true)
      expect(
        isGrantUsable({ ...fresh, consumedAt: at(10) }, request, at(11)),
        scope
      ).toBe(false)
    }
  })
})

describe('isEvidenceFresh', () => {
  it('accepts proof from this moment', () => {
    expect(isEvidenceFresh('security:change', at(0), at(0))).toBe(true)
  })

  it('accepts older proof while its window is open', () => {
    expect(isEvidenceFresh('security:change', at(0), at(599))).toBe(true)
  })

  it('refuses proof whose window has closed', () => {
    expect(isEvidenceFresh('security:change', at(0), at(600))).toBe(false)
    expect(isEvidenceFresh('withdrawal:create', at(0), at(300))).toBe(false)
  })

  it('refuses proof dated in the future, beyond a small clock skew', () => {
    expect(isEvidenceFresh('security:change', at(3), at(0))).toBe(true)
    expect(isEvidenceFresh('security:change', at(60), at(0))).toBe(false)
  })
})
