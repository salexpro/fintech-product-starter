import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import {
  approveNotesFor,
  canAskAgain,
  travelRuleActionGate,
  type TravelRuleGateRecord,
} from './ops-gate'
import { TRAVEL_RULE_REVIEW_REASONS } from './record'

const record: TravelRuleGateRecord = {
  state: 'in_review',
  heldBy: 'provider',
  providerId: 'harbor',
  recipient: 'self',
  reviewReason: 'NO_ANSWER',
  controlShown: false,
  assessedHolderId: null,
}
const reviewer = permissionsFor(['ops_reviewer'])

const gate = (
  patch: Partial<TravelRuleGateRecord> = {},
  input: Partial<Parameters<typeof travelRuleActionGate>[0]> = {}
) =>
  travelRuleActionGate({
    record: { ...record, ...patch },
    permissions: reviewer,
    actorId: 'staff',
    customerUserId: 'customer',
    ...input,
  })
const reasonOf = (answer: ReturnType<typeof gate>['approve']) =>
  answer.allowed ? null : answer.reason

describe('travelRuleActionGate', () => {
  it('opens every action on a record in review for a reviewer', () => {
    expect(Object.values(gate()).every((answer) => answer.allowed)).toBe(true)
  })

  it.each(['recorded', 'sent', 'satisfied', 'declined', 'cancelled'] as const)(
    'closes every action on a record that is %s',
    (state) => {
      for (const answer of Object.values(gate({ state }))) {
        expect(reasonOf(answer)).toBe('TRAVEL_RULE_NOT_IN_REVIEW')
      }
    }
  )

  it('is closed for an auditor, for the customer and for another tour', () => {
    expect(
      reasonOf(gate({}, { permissions: permissionsFor(['auditor']) }).approve)
    ).toBe('TRAVEL_RULE_DECIDE_NOT_PERMITTED')
    expect(reasonOf(gate({}, { actorId: 'customer' }).reject)).toBe(
      'TRAVEL_RULE_OWN_CUSTOMER'
    )
    expect(
      reasonOf(gate({}, { journey: { record: 'a', caller: 'b' } }).approve)
    ).toBe('DEMO_OTHER_TOUR')
  })

  it('offers to ask again only where the answer can change', () => {
    const closed = TRAVEL_RULE_REVIEW_REASONS.filter(
      (reviewReason) => !canAskAgain({ ...record, reviewReason })
    )
    expect(closed).toEqual(['THIRD_PERSON_WALLET', 'ORIGINATOR_NAME_MISSING'])
    const unlisted = {
      reviewReason: 'PROVIDER_NOT_REACHABLE',
      providerId: null,
    } as const
    expect(reasonOf(gate(unlisted).ask_again)).toBe(
      'TRAVEL_RULE_NOTHING_TO_ASK'
    )
    expect(gate(unlisted).approve.allowed).toBe(true)
  })
})

describe('approveNotesFor', () => {
  const wallet = {
    ...record,
    heldBy: 'self_hosted',
    providerId: null,
  } as const

  it('offers only what is true of each reason', () => {
    const notes = Object.fromEntries(
      TRAVEL_RULE_REVIEW_REASONS.map((reviewReason) => [
        reviewReason,
        approveNotesFor({
          ...(['CONTROL_NOT_SHOWN', 'THIRD_PERSON_WALLET'].includes(
            reviewReason
          )
            ? wallet
            : record),
          reviewReason,
        }),
      ])
    )
    expect(notes).toEqual({
      HOLDER_MISMATCH: ['DATA_SENT_ANOTHER_WAY'],
      PROVIDER_NOT_REACHABLE: ['DATA_SENT_ANOTHER_WAY'],
      CONTROL_NOT_SHOWN: ['CONTROL_CONFIRMED'],
      THIRD_PERSON_WALLET: ['RECIPIENT_VERIFIED'],
      ORIGINATOR_NAME_MISSING: [],
      CUSTOMER_NOT_PAYABLE: [],
      EXCHANGE_UNAVAILABLE: ['DATA_SENT_ANOTHER_WAY'],
      EXCHANGE_FAILED: ['DATA_SENT_ANOTHER_WAY'],
      NO_ANSWER: ['DATA_SENT_ANOTHER_WAY'],
    })
  })

  it.each(TRAVEL_RULE_REVIEW_REASONS)(
    'offers nothing for %s while the address was not looked up',
    (reviewReason) => {
      expect(
        approveNotesFor({ ...record, reviewReason, controlShown: null })
      ).toEqual([])
    }
  )

  it('offers nothing after a failure that left the send unjudged', () => {
    const failed = { reviewReason: 'EXCHANGE_UNAVAILABLE' } as const
    expect(approveNotesFor({ ...wallet, ...failed })).toEqual([])
    expect(
      approveNotesFor({ ...record, ...failed, assessedHolderId: 'quarry' })
    ).toEqual([])
    expect(
      approveNotesFor({ ...record, ...failed, assessedHolderId: 'harbor' })
    ).toEqual(['DATA_SENT_ANOTHER_WAY'])
  })

  it('closes Approve with what a person can do instead', () => {
    const { approve, reject, ask_again } = gate({
      reviewReason: 'ORIGINATOR_NAME_MISSING',
      controlShown: null,
    })
    expect(approve).toMatchObject({
      reason: 'TRAVEL_RULE_CANNOT_APPROVE',
      message: expect.stringMatching(/no name.*Reject it.*send again/),
    })
    expect(reject.allowed).toBe(true)
    expect(ask_again.allowed).toBe(false)

    const unpaid = gate({
      reviewReason: 'CUSTOMER_NOT_PAYABLE',
      controlShown: null,
    })
    expect(unpaid.approve).toMatchObject({
      reason: 'TRAVEL_RULE_CANNOT_APPROVE',
      message: expect.stringMatching(/Ask again once they can be, or reject/),
    })
    expect(unpaid.reject.allowed && unpaid.ask_again.allowed).toBe(true)
  })
})
