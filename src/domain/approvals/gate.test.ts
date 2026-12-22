import { describe, expect, it } from 'vitest'

import { ROLE_PERMISSIONS } from '../authz/permissions'
import { approvalGate, type ApprovalGateInput } from './gate'

const NOW = new Date('2026-03-06T17:00:00.000Z')

const gate = (
  changes: Partial<Omit<ApprovalGateInput, 'request'>> & {
    request?: Partial<ApprovalGateInput['request']>
  } = {}
) => {
  const { request, ...input } = changes
  return approvalGate({
    subjectUnchanged: true,
    permissions: ROLE_PERMISSIONS.ops_reviewer,
    actorId: 'riley',
    now: NOW,
    ...input,
    request: {
      state: 'pending',
      expiresAt: new Date(NOW.getTime() + 1),
      requestedBy: 'morgan',
      aboutUserId: 'customer',
      ...request,
    },
  })
}
const reasonOf = (answer: { allowed: boolean; reason?: string }) =>
  answer.allowed ? 'allowed' : answer.reason

describe('approvalGate', () => {
  it('lets another member of staff approve or decline', () => {
    expect(gate()).toEqual({
      approve: { allowed: true },
      decline: { allowed: true },
    })
  })

  it.each([
    [
      'it has ended',
      { request: { state: 'declined' } },
      'APPROVAL_CLOSED',
      'APPROVAL_CLOSED',
    ],
    [
      'its time is up, to the moment',
      { request: { expiresAt: NOW } },
      'APPROVAL_EXPIRED',
      'allowed',
    ],
    [
      'the role only reads',
      { permissions: ROLE_PERMISSIONS.auditor },
      'APPROVAL_DECIDE_NOT_PERMITTED',
      'APPROVAL_DECIDE_NOT_PERMITTED',
    ],
    [
      'the person asked for it: they may only withdraw it',
      { actorId: 'morgan' },
      'APPROVAL_OWN_REQUEST',
      'allowed',
    ],
    [
      'it is about their own account',
      { actorId: 'customer' },
      'APPROVAL_OWN_ACCOUNT',
      'allowed',
    ],
    [
      'the record changed',
      { subjectUnchanged: false },
      'APPROVAL_SUBJECT_CHANGED',
      'allowed',
    ],
    [
      "it is of another visitor's tour",
      { journey: { record: 'a', caller: 'b' } },
      'DEMO_OTHER_TOUR',
      'DEMO_OTHER_TOUR',
    ],
  ] as const)('refuses when %s', (_, changes, approve, decline) => {
    const answers = gate(changes)
    expect(reasonOf(answers.approve)).toBe(approve)
    expect(reasonOf(answers.decline)).toBe(decline)
  })
})
