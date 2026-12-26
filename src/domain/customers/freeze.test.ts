import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import {
  FREEZE_REASON_LABELS,
  FREEZE_REASONS,
  isFreezeReason,
  isTakeover,
  statusReasonLabel,
  UNFREEZE_REASON_LABELS,
  UNFREEZE_REASONS,
  wasFrozenSince,
} from './freeze'

describe('the reasons of a freeze', () => {
  it('are codes the logs take, each with words for staff', () => {
    for (const reason of FREEZE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
      expect(statusReasonLabel(reason)).toBe(FREEZE_REASON_LABELS[reason])
    }
    for (const reason of UNFREEZE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
      expect(statusReasonLabel(reason)).toBe(UNFREEZE_REASON_LABELS[reason])
    }
  })

  it('never mean two things, though both lists share one column', () => {
    const all: string[] = [...FREEZE_REASONS, ...UNFREEZE_REASONS]
    expect(new Set(all).size).toBe(all.length)
  })

  it('tell a freeze from letting go on, and from anything else', () => {
    expect(isFreezeReason('TAKEOVER_REPORTED')).toBe(true)
    for (const value of ['CUSTOMER_IDENTIFIED', 'takeover', '', null, 1]) {
      expect(isFreezeReason(value)).toBe(false)
    }
  })

  it('have no words for a code they do not know, such as one of a rule', () => {
    expect(statusReasonLabel(null)).toBeNull()
    expect(statusReasonLabel('SCREENING_HIT')).toBeNull()
    // Not a property that every object has
    expect(statusReasonLabel('toString')).toBeNull()
  })

  it('say when somebody else may have been in the account', () => {
    expect(FREEZE_REASONS.filter(isTakeover)).toEqual([
      'TAKEOVER_REPORTED',
      'TAKEOVER_SUSPECTED',
    ])
    expect(isTakeover(null)).toBe(false)
  })
})

describe('wasFrozenSince', () => {
  it('goes by the count of freezes, and not by whether the account is frozen', () => {
    expect(wasFrozenSince({ customerFreezes: 0 }, { freezes: 0 })).toBe(false)
    expect(wasFrozenSince({ customerFreezes: 0 }, { freezes: 1 })).toBe(true)
    expect(wasFrozenSince({ customerFreezes: 1 }, { freezes: 2 })).toBe(true)
    // Asked for, or sent on by a person, after the last one
    expect(wasFrozenSince({ customerFreezes: 2 }, { freezes: 2 })).toBe(false)
  })
})
