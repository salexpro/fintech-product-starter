import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import { BUSINESS_APPLICATION_STATES } from './application'
import {
  approvalNeedsReason,
  KYB_GATE_REASONS,
  KYB_OPS_ACTIONS,
  kybActionGate,
  kybGateMessage,
  type KybGateInput,
  type KybGateReason,
} from './ops-gate'

const ACTOR = 'user_riley'

const gateFor = (patch: Partial<KybGateInput> = {}) =>
  kybActionGate({
    application: { state: 'in_review' },
    outcomes: ['clear', 'clear'],
    permissions: permissionsFor(['ops_reviewer']),
    actorId: ACTOR,
    applicantUserId: 'user_dana',
    ...patch,
  })

const cases = BUSINESS_APPLICATION_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].map((own) => ({ state, role, own }))
  )
)

describe('kybActionGate', () => {
  it.each(cases)(
    'an application that is $state, a caller with role $role, own: $own',
    ({ state, role, own }) => {
      const gate = gateFor({
        application: { state },
        permissions: role ? permissionsFor([role]) : [],
        applicantUserId: own ? ACTOR : 'user_dana',
      })
      const decides = role === 'ops_reviewer' || role === 'ops_admin'
      const reason: KybGateReason | null =
        state !== 'in_review'
          ? 'KYB_APPLICATION_NOT_IN_REVIEW'
          : !decides
            ? 'KYB_DECIDE_NOT_PERMITTED'
            : own
              ? 'KYB_OWN_APPLICATION'
              : null
      for (const action of KYB_OPS_ACTIONS) {
        expect(gate[action]).toEqual(
          reason === null
            ? { allowed: true }
            : {
                allowed: false,
                reason,
                message: kybGateMessage(reason, state),
              }
        )
      }
    }
  )

  it.each([
    ['one failed', ['clear', 'failed']],
    ['one was never checked', ['clear', null]],
  ] as const)('refuses only the approval while %s', (_, outcomes) => {
    const gate = gateFor({ outcomes })
    expect(gate.approve).toMatchObject({ reason: 'KYB_CHECK_FAILED' })
    expect(gate.reject).toEqual({ allowed: true })
    expect(gate.request_changes).toEqual({ allowed: true })
  })

  it('leaves an approval open when something was only referred', () => {
    expect(gateFor({ outcomes: ['refer'] }).approve).toEqual({ allowed: true })
  })

  it('answers with stable codes', () => {
    for (const reason of KYB_GATE_REASONS) {
      expect(isReasonCode(reason)).toBe(true)
      expect(kybGateMessage(reason, 'draft').length).toBeGreaterThan(10)
    }
  })
})

describe('approvalNeedsReason', () => {
  it.each([
    [['clear'], [], false],
    [['clear', 'refer'], [], true],
    [['clear'], ['UNDECLARED_SHARE'], true],
  ])('with outcomes %j and flags %j is %s', (outcomes, flags, needs) => {
    expect(
      approvalNeedsReason({ outcomes: outcomes as ['clear'], flags })
    ).toBe(needs)
  })
})
