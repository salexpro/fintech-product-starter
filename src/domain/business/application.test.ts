import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import {
  BUSINESS_APPLICATION_REASONS,
  BUSINESS_APPLICATION_STATES,
  businessApplicationMachine,
  customerKybRejectReason,
  EXPIRY_COPY,
  expiryReasonOf,
  KYB_APPROVE_REASON_CODES,
  KYB_CHANGE_REQUEST_CODES,
  KYB_REJECT_REASON_CODES,
  KYB_REJECT_REASONS,
  mayStartBusinessApplication,
  OPEN_BUSINESS_STATES,
} from './application'

describe('the states of a business application', () => {
  it('move only as listed here', () => {
    const moves = BUSINESS_APPLICATION_STATES.flatMap((from) =>
      businessApplicationMachine.next(from).map((to) => `${from} > ${to}`)
    )
    expect(moves).toEqual([
      'draft > submitted',
      'draft > expired',
      'submitted > checking',
      'submitted > expired',
      'checking > in_review',
      'checking > expired',
      'in_review > approved',
      'in_review > rejected',
      'in_review > needs_info',
      'needs_info > submitted',
      'needs_info > expired',
    ])
  })

  it('reach approved from a review and from nowhere else', () => {
    expect(
      BUSINESS_APPLICATION_STATES.filter((state) =>
        businessApplicationMachine.canTransition(state, 'approved')
      )
    ).toEqual(['in_review'])
  })

  it('are open until an end', () => {
    expect(OPEN_BUSINESS_STATES).toEqual([
      'draft',
      'submitted',
      'checking',
      'in_review',
      'needs_info',
    ])
  })
})

describe('mayStartBusinessApplication', () => {
  it.each([
    [null, true],
    [{ state: 'expired', retryAllowed: false }, true],
    [{ state: 'rejected', retryAllowed: true }, true],
    [{ state: 'rejected', retryAllowed: false }, false],
    [{ state: 'approved', retryAllowed: false }, false],
    [{ state: 'draft', retryAllowed: false }, false],
    [{ state: 'in_review', retryAllowed: false }, false],
  ] as const)('after %j is %s', (latest, may) => {
    expect(mayStartBusinessApplication(latest)).toBe(may)
  })
})

describe('the reasons', () => {
  it('are codes the database takes', () => {
    for (const code of [
      ...KYB_REJECT_REASON_CODES,
      ...KYB_APPROVE_REASON_CODES,
      ...KYB_CHANGE_REQUEST_CODES,
      ...Object.values(BUSINESS_APPLICATION_REASONS),
    ]) {
      expect(isReasonCode(code), code).toBe(true)
    }
  })

  it('tell the customer only what may be told, and a final one never', () => {
    for (const code of KYB_REJECT_REASON_CODES) {
      const { shownToCustomer, retryAllowed } = KYB_REJECT_REASONS[code]
      expect(customerKybRejectReason(code)).toBe(shownToCustomer ? code : null)
      if (!retryAllowed) expect(shownToCustomer).toBe(false)
    }
    expect(customerKybRejectReason('toString')).toBeNull()
    expect(customerKybRejectReason(null)).toBeNull()
  })
})

describe('why an application was closed, as the applicant is told', () => {
  it('is the thirty days only when they left it, and never names the provider', () => {
    expect(expiryReasonOf('LEFT_UNFINISHED')).toBe('left_unfinished')
    for (const code of ['CHECK_TIMED_OUT', 'PROVIDER_REJECTED', null]) {
      expect(expiryReasonOf(code)).toBe('checks_not_finished')
    }
    expect(Object.values(EXPIRY_COPY).join(' ')).not.toMatch(
      /provider|reject|refus/i
    )
  })
})
