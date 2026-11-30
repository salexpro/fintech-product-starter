import { describe, expect, it } from 'vitest'

import {
  HOLD_CUSTOMER_COPY,
  HOLD_OPS_COPY,
  HOLD_REVIEW_EXPECTED,
  holdCustomerCopy,
  holdOpsCopy,
} from './hold-copy'
import { HOLD_REASONS } from './holds'

describe('what a customer is told', () => {
  it('has an entry for every reason, and for nothing else', () => {
    expect(Object.keys(HOLD_CUSTOMER_COPY).sort()).toEqual(
      [...HOLD_REASONS].sort()
    )
  })

  it('is the same neutral text whatever the reason', () => {
    const [first, ...rest] = HOLD_REASONS.map(
      (reason) => HOLD_CUSTOMER_COPY[reason]
    )
    for (const copy of rest) expect(copy).toEqual(first)
    for (const reason of HOLD_REASONS) {
      expect(holdCustomerCopy(reason)).toEqual(first)
    }
  })

  it.each([
    ['a reason this build does not know', 'SCREENING_RULE_ADDED_LATER'],
    ['no reason', undefined],
    ['null', null],
    ['an empty string', ''],
    ['the name of an object method', 'toString'],
  ])('is the same for %s', (_, reason) => {
    expect(holdCustomerCopy(reason)).toEqual(
      holdCustomerCopy('SCREENING_AMOUNT_LIMIT')
    )
  })

  it('says it is a review and when to expect an answer', () => {
    const copy = holdCustomerCopy('SCREENING_COUNTERPARTY_WATCHED')
    expect(copy.title).toBe('In review')
    expect(copy.description).toMatch(/review/)
    expect(copy.description).toContain(HOLD_REVIEW_EXPECTED)
  })

  it('never says why', () => {
    // Words that would tell the person what was looked at
    const telling =
      /limit|amount|list|watch|sanction|provider|screen|counterparty|rule|risk|fraud|flag|hold|compliance/i
    for (const reason of [...HOLD_REASONS, undefined]) {
      const copy = holdCustomerCopy(reason)
      expect(`${copy.title} ${copy.description}`).not.toMatch(telling)
    }
    const text = JSON.stringify(Object.values(HOLD_CUSTOMER_COPY))
    for (const reason of HOLD_REASONS) expect(text).not.toContain(reason)
  })

  it('cannot be changed by a caller', () => {
    const copy = holdCustomerCopy('SCREENING_AMOUNT_LIMIT')
    expect(Object.isFrozen(copy)).toBe(true)
  })
})

describe('what ops is told', () => {
  it('has an entry for every reason, and for nothing else', () => {
    expect(Object.keys(HOLD_OPS_COPY).sort()).toEqual([...HOLD_REASONS].sort())
  })

  it('gives each reason a label and a meaning of its own', () => {
    const labels = HOLD_REASONS.map((reason) => HOLD_OPS_COPY[reason].label)
    const meanings = HOLD_REASONS.map((reason) => HOLD_OPS_COPY[reason].meaning)
    expect(new Set(labels).size).toBe(HOLD_REASONS.length)
    expect(new Set(meanings).size).toBe(HOLD_REASONS.length)
    for (const reason of HOLD_REASONS) {
      const { label, meaning } = holdOpsCopy(reason)
      expect(label.length).toBeGreaterThan(5)
      expect(label).not.toMatch(/\.$/)
      expect(meaning).toMatch(/\.$/)
    }
  })

  it('says something for a reason it does not know, and names the code', () => {
    expect(holdOpsCopy('SCREENING_RULE_ADDED_LATER')).toEqual({
      label: 'Held for review',
      meaning: expect.stringContaining('SCREENING_RULE_ADDED_LATER'),
    })
  })

  it('differs from what the customer is told', () => {
    const customer = holdCustomerCopy('SCREENING_AMOUNT_LIMIT').description
    for (const reason of HOLD_REASONS) {
      expect(HOLD_OPS_COPY[reason].meaning).not.toBe(customer)
    }
  })
})
