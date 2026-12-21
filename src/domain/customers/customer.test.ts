import { describe, expect, it } from 'vitest'

import {
  CUSTOMER_ERROR_CODES,
  CUSTOMER_STATUSES,
  isCustomerStatus,
  isVerified,
} from './customer'

describe('customer statuses', () => {
  it('are the three the schema checks for', () => {
    expect(CUSTOMER_STATUSES).toEqual(['active', 'restricted', 'closed'])
  })

  it('tell a status from any other value', () => {
    for (const status of CUSTOMER_STATUSES) {
      expect(isCustomerStatus(status)).toBe(true)
    }
    for (const value of ['ACTIVE', 'frozen', '', null, undefined, 1]) {
      expect(isCustomerStatus(value)).toBe(false)
    }
  })
})

describe('isVerified', () => {
  it('is true once the identity checks have a time', () => {
    expect(isVerified({ verifiedAt: new Date('2026-03-01T10:00:00Z') })).toBe(
      true
    )
    expect(isVerified({ verifiedAt: null })).toBe(false)
  })
})

describe('the customer error codes', () => {
  it('are stable', () => {
    expect(CUSTOMER_ERROR_CODES).toEqual({
      required: 'CUSTOMER_REQUIRED',
      is_business: 'CUSTOMER_IS_BUSINESS',
      is_person: 'CUSTOMER_IS_PERSON',
    })
  })
})
