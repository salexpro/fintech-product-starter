import { describe, expect, it } from 'vitest'

import { ONBOARDING_ERROR_CODES } from './errors'
import {
  isSandboxCheckOutcome,
  SANDBOX_CHECK_OUTCOME_CODES,
  SANDBOX_CHECK_OUTCOMES,
  sandboxOutcomesMarkdown,
} from './sandbox'

describe('the sandbox outcomes', () => {
  it('are the six a visitor can pick', () => {
    expect(SANDBOX_CHECK_OUTCOME_CODES).toEqual([
      'approve',
      'request_info',
      'refer',
      'decline_retry',
      'decline_final',
      'expire',
    ])
  })

  it('each have a label and a sentence that says what happens', () => {
    for (const { label, description } of SANDBOX_CHECK_OUTCOMES) {
      expect(label).not.toBe('')
      expect(description).toMatch(/\.$/)
    }
    const labels = SANDBOX_CHECK_OUTCOMES.map((entry) => entry.label)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('tell an outcome from any other value', () => {
    expect(isSandboxCheckOutcome('approve')).toBe(true)
    for (const value of ['approved', 'APPROVE', '', null, 1]) {
      expect(isSandboxCheckOutcome(value)).toBe(false)
    }
  })

  it('print as a table with a row for each', () => {
    const lines = sandboxOutcomesMarkdown().split('\n')
    expect(lines).toHaveLength(SANDBOX_CHECK_OUTCOMES.length + 2)
    expect(lines[0]).toBe('| Pick | Outcome | What happens |')
    expect(lines[2]).toContain('`approve`')
  })
})

describe('the onboarding error codes', () => {
  it('are stable', () => {
    expect(ONBOARDING_ERROR_CODES).toEqual({
      already_verified: 'ONBOARDING_ALREADY_VERIFIED',
      locked: 'ONBOARDING_LOCKED',
      closed: 'ONBOARDING_CLOSED',
      nothing_to_submit: 'ONBOARDING_NOTHING_TO_SUBMIT',
      info_missing: 'ONBOARDING_INFO_MISSING',
      not_in_review: 'KYC_APPLICATION_NOT_IN_REVIEW',
      own_application: 'KYC_OWN_APPLICATION',
      check_not_open: 'KYC_CHECK_NOT_OPEN',
    })
  })
})
