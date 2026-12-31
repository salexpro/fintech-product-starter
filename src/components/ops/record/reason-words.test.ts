import { describe, expect, it } from 'vitest'

import { APPROVAL_LAPSE_REASONS } from '~domain/approvals/request'
import { HOLD_PAST_REJECT_NOTES, HOLD_REASONS } from '~domain/compliance/holds'
import { CONVERSION_REASONS } from '~domain/conversions/conversion'
import { FREEZE_REASONS, UNFREEZE_REASONS } from '~domain/customers/freeze'
import { LEVEL_NOTES } from '~domain/limits/level-gate'
import { ORDER_CANCEL_NOTES } from '~domain/orders/ops-gate'
import { ORDER_REASONS } from '~domain/orders/order'
import {
  APPLICATION_REASONS,
  REFERRAL_REASONS,
} from '~domain/onboarding/application'
import { OUTBOX_SWITCH_NOTES } from '~domain/outbox/ops-gate'
import { RESOLVE_REASONS } from '~domain/reconciliation/break'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  TRAVEL_RULE_DECLINE_REASONS,
  TRAVEL_RULE_REVIEW_REASONS,
} from '~domain/travel-rule/record'

import { plainWords, reasonInWords } from './reason-words'

describe('reasonInWords', () => {
  it('has a sentence for every code the flows store, and not the code said slowly', () => {
    const codes = [
      ...Object.values(TRANSFER_REASONS),
      ...Object.values(ORDER_REASONS),
      ...Object.values(CONVERSION_REASONS),
      ...ORDER_CANCEL_NOTES,
      ...OUTBOX_SWITCH_NOTES,
      ...APPROVAL_LAPSE_REASONS,
      ...HOLD_REASONS,
      ...HOLD_PAST_REJECT_NOTES,
      ...Object.values(APPLICATION_REASONS),
      ...Object.keys(REFERRAL_REASONS),
      ...RESOLVE_REASONS,
      ...TRAVEL_RULE_REVIEW_REASONS,
      ...TRAVEL_RULE_DECLINE_REASONS,
      ...FREEZE_REASONS,
      ...UNFREEZE_REASONS,
      // The words of this one are its own
      ...LEVEL_NOTES.filter((note) => note !== 'UNUSUAL_ACTIVITY'),
    ]
    const saidSlowly = codes.filter(
      (code) => reasonInWords(code) === plainWords(code)
    )
    expect(saidSlowly).toEqual([])
  })

  it('goes into a line of facts: no full stop, and no word to the customer', () => {
    for (const code of [...Object.values(ORDER_REASONS), 'CHECK_TIMED_OUT']) {
      expect(reasonInWords(code)).not.toMatch(/\.$|\byou\b/i)
    }
  })

  it('reads a code it does not know as its own words', () => {
    expect(reasonInWords('SOMETHING_NEW')).toBe('Something new')
    expect(reasonInWords('constructor')).toBe('Constructor')
  })
})
