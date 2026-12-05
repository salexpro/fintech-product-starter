import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import { APPLICATION_STATES, type ApplicationState } from './application'
import { ONBOARDING_ERROR_CODES } from './errors'
import {
  KYC_DECIDE_PERMISSION,
  KYC_GATE_REASONS,
  KYC_OPS_ACTIONS,
  kycActionGate,
  kycGateMessage,
  type KycGateReason,
} from './ops-gate'

const ACTOR = 'user_riley'
const APPLICANT = 'user_sam'

/** Every case the gate can meet: a state, a role, and whose application it is. */
const cases = APPLICATION_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].map((own) => ({ state, role, own }) as const)
  )
)

/** The answer the rules give, written out apart from the function. */
function expected(
  state: ApplicationState,
  permissions: readonly Permission[],
  own: boolean
): KycGateReason | null {
  if (state !== 'in_review') return 'KYC_APPLICATION_NOT_IN_REVIEW'
  if (!permissions.includes('ops:kyc:decide')) {
    return 'KYC_DECIDE_NOT_PERMITTED'
  }
  if (own) return 'KYC_OWN_APPLICATION'
  return null
}

describe('kycActionGate: the whole matrix', () => {
  it('covers every state, every role and both sides of the own rule', () => {
    expect(cases).toHaveLength(
      APPLICATION_STATES.length * (ROLES.length + 1) * 2
    )
  })

  it.each(cases)(
    'an application that is $state, a caller with role $role, own: $own',
    ({ state, role, own }) => {
      const permissions = role ? permissionsFor([role]) : []
      const gate = kycActionGate({
        application: { state },
        permissions,
        actorId: ACTOR,
        applicantUserId: own ? ACTOR : APPLICANT,
      })

      expect(Object.keys(gate).sort()).toEqual([...KYC_OPS_ACTIONS].sort())
      const reason = expected(state, permissions, own)
      for (const action of KYC_OPS_ACTIONS) {
        if (reason === null) {
          expect(gate[action]).toEqual({ allowed: true })
        } else {
          expect(gate[action]).toEqual({
            allowed: false,
            reason,
            message: kycGateMessage(reason, state),
          })
        }
      }
    }
  )

  it('opens an application in review to a reviewer and an admin, and to nobody else', () => {
    const allowed = ROLES.filter(
      (role) =>
        kycActionGate({
          application: { state: 'in_review' },
          permissions: permissionsFor([role]),
          actorId: ACTOR,
          applicantUserId: APPLICANT,
        }).approve.allowed
    )
    expect(allowed).toEqual(['ops_reviewer', 'ops_admin'])
  })
})

describe('the order of the rules', () => {
  it('names an application that is not in review first, whoever asks', () => {
    for (const state of APPLICATION_STATES.filter((s) => s !== 'in_review')) {
      const gate = kycActionGate({
        application: { state },
        permissions: [],
        actorId: APPLICANT,
        applicantUserId: APPLICANT,
      })
      expect(gate.reject, state).toMatchObject({
        reason: 'KYC_APPLICATION_NOT_IN_REVIEW',
      })
    }
  })

  it('names a missing permission before the own rule', () => {
    const gate = kycActionGate({
      application: { state: 'in_review' },
      permissions: permissionsFor(['auditor']),
      actorId: APPLICANT,
      applicantUserId: APPLICANT,
    })
    expect(gate.approve).toMatchObject({ reason: 'KYC_DECIDE_NOT_PERMITTED' })
  })

  it('stops a reviewer at an application of their own', () => {
    const gate = kycActionGate({
      application: { state: 'in_review' },
      permissions: [KYC_DECIDE_PERMISSION],
      actorId: APPLICANT,
      applicantUserId: APPLICANT,
    })
    expect(gate.approve).toMatchObject({ reason: 'KYC_OWN_APPLICATION' })
    expect(gate.reject).toMatchObject({ reason: 'KYC_OWN_APPLICATION' })
  })
})

describe('the reasons', () => {
  it('are reason codes, and use the codes the API answers with', () => {
    expect(KYC_GATE_REASONS).toEqual([
      'KYC_APPLICATION_NOT_IN_REVIEW',
      'KYC_DECIDE_NOT_PERMITTED',
      'KYC_OWN_APPLICATION',
      'DEMO_OTHER_TOUR',
    ])
    for (const reason of KYC_GATE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    expect(KYC_GATE_REASONS).toContain(ONBOARDING_ERROR_CODES.not_in_review)
    expect(KYC_GATE_REASONS).toContain(ONBOARDING_ERROR_CODES.own_application)
  })

  it('each have one short sentence, in plain words', () => {
    for (const reason of KYC_GATE_REASONS) {
      for (const state of APPLICATION_STATES) {
        const message = kycGateMessage(reason, state)
        expect(message).toMatch(/^[A-Z].*\.$/)
        expect(message.length).toBeLessThan(100)
        expect(message).not.toMatch(/[–—]/)
        expect(message).not.toContain(reason)
      }
    }
  })

  it('say which way a decided application went', () => {
    const notInReview = 'KYC_APPLICATION_NOT_IN_REVIEW' as const
    expect(kycGateMessage(notInReview, 'approved')).toContain('approved')
    expect(kycGateMessage(notInReview, 'rejected')).toContain('rejected')
    expect(kycGateMessage(notInReview, 'expired')).toContain('ran out of time')
  })
})
