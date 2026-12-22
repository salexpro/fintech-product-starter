import { describe, expect, it } from 'vitest'

import {
  grantExpiry,
  isEvidenceFresh,
  isGrantUsable,
  isStepUpMethod,
  isStepUpScope,
  STEP_UP_POLICY,
  STEP_UP_SCOPE_LABELS,
  STEP_UP_SCOPES,
  type GrantState,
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

  // The table from the plan, spelled out
  it.each<[StepUpScope, number, boolean]>([
    ['withdrawal:create', 300, true],
    ['destination:add', 300, false],
    ['api_key:create', 300, false],
    ['api_key:rotate', 300, false],
    ['security:change', 600, false],
    ['ops:hold:release', 600, false],
    ['ops:role:assign', 600, false],
    ['ops:outbox:switch', 600, false],
    ['ops:transfer:resolve', 300, true],
    ['ops:order:resolve', 300, true],
    ['ops:outbox:requeue', 600, false],
    ['webhook:manage', 300, false],
    ['passkey:add', 300, true],
  ])('%s lasts %i seconds, single use: %s', (scope, seconds, singleUse) => {
    expect(STEP_UP_POLICY[scope]).toEqual({
      windowSeconds: seconds,
      singleUse,
    })
  })

  it('keeps every window short', () => {
    for (const scope of STEP_UP_SCOPES) {
      const { windowSeconds } = STEP_UP_POLICY[scope]
      expect(windowSeconds).toBeGreaterThan(0)
      expect(windowSeconds).toBeLessThanOrEqual(600)
    }
  })

  it('makes single use only the scopes whose every write moves or returns money, or adds a way in', () => {
    expect(
      STEP_UP_SCOPES.filter((scope) => STEP_UP_POLICY[scope].singleUse)
    ).toEqual([
      'withdrawal:create',
      'ops:transfer:resolve',
      'ops:order:resolve',
      'passkey:add',
      'ops:approval:decide',
    ])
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
  const grant = (overrides: Partial<GrantState> = {}): GrantState => ({
    scope: 'security:change',
    expiresAt: at(600),
    singleUse: false,
    consumedAt: null,
    ...overrides,
  })

  it('accepts a live grant for the scope', () => {
    expect(isGrantUsable(grant(), 'security:change', at(599))).toBe(true)
  })

  it('refuses a grant at and after its expiry', () => {
    expect(isGrantUsable(grant(), 'security:change', at(600))).toBe(false)
    expect(isGrantUsable(grant(), 'security:change', at(601))).toBe(false)
  })

  it('refuses a grant for another scope', () => {
    for (const scope of STEP_UP_SCOPES) {
      expect(isGrantUsable(grant(), scope, at(1))).toBe(
        scope === 'security:change'
      )
    }
  })

  it('refuses a single-use grant that was spent', () => {
    const spent = grant({
      scope: 'withdrawal:create',
      singleUse: true,
      consumedAt: at(10),
    })
    expect(isGrantUsable(spent, 'withdrawal:create', at(11))).toBe(false)
    expect(
      isGrantUsable({ ...spent, consumedAt: null }, 'withdrawal:create', at(11))
    ).toBe(true)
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
