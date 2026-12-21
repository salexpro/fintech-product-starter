import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { BUSINESS_ERROR_CODES } from './errors'
import {
  FINDING_REASONS,
  SANDBOX_COMPANIES,
  SANDBOX_COMPANY_IDS,
  SANDBOX_PEOPLE,
  SANDBOX_PERSON_IDS,
  sandboxCompany,
  sandboxCompanyIdOf,
  sandboxPerson,
  sandboxPersonIdOf,
  sandboxRegisterMarkdown,
} from './sandbox'

const entries = [
  ...Object.values(SANDBOX_COMPANIES),
  ...Object.values(SANDBOX_PEOPLE),
]

describe('the made-up register', () => {
  it('has something for each way a check can end, companies and people alike', () => {
    for (const list of [SANDBOX_COMPANIES, SANDBOX_PEOPLE]) {
      expect(
        new Set(Object.values(list).map(({ finding }) => finding.outcome))
      ).toEqual(new Set(['clear', 'refer', 'failed']))
    }
  })

  it('gives a reason the product knows exactly when a check is not clear', () => {
    for (const { finding } of entries) {
      if (finding.outcome === 'clear') expect(finding.reason).toBeNull()
      else expect(Object.keys(FINDING_REASONS)).toContain(finding.reason)
    }
    for (const code of Object.keys(FINDING_REASONS)) {
      expect(isReasonCode(code)).toBe(true)
    }
  })

  it('is plainly made up', () => {
    for (const id of SANDBOX_COMPANY_IDS) {
      expect(sandboxCompany(id).legalName).toMatch(/^Example /)
      expect(sandboxCompany(id).registrationNumber).toMatch(/^DEMO-/)
    }
  })

  it('finds a pick again from what is stored', () => {
    for (const id of SANDBOX_COMPANY_IDS) {
      expect(sandboxCompanyIdOf(sandboxCompany(id).registrationNumber)).toBe(id)
    }
    for (const id of SANDBOX_PERSON_IDS) {
      expect(sandboxPersonIdOf(sandboxPerson(id).name)).toBe(id)
    }
    expect(sandboxCompanyIdOf(null)).toBeNull()
    expect(sandboxPersonIdOf('Visitor 4821')).toBeNull()
  })

  it('prints as a table with a row for each', () => {
    expect(sandboxRegisterMarkdown().split('\n')).toHaveLength(
      entries.length + 2
    )
  })
})

describe('the business error codes', () => {
  it('are stable', () => {
    expect(BUSINESS_ERROR_CODES).toEqual({
      already_verified: 'BUSINESS_ALREADY_VERIFIED',
      locked: 'BUSINESS_APPLICATION_LOCKED',
      closed: 'BUSINESS_APPLICATION_CLOSED',
      not_in_review: 'KYB_APPLICATION_NOT_IN_REVIEW',
      own_application: 'KYB_OWN_APPLICATION',
      check_failed: 'KYB_CHECK_FAILED',
      reason_required: 'KYB_APPROVAL_REASON_REQUIRED',
    })
  })
})
