import { describe, expect, it } from 'vitest'

import {
  isReasonCode,
  REASON_CODE_PATTERN,
  REASON_CODE_SQL_PATTERN,
} from './reason-code'

describe('isReasonCode', () => {
  it.each([
    'SCREENING_HOLD',
    'PROVIDER_REJECTED',
    'A',
    'KYC_2',
    'X'.repeat(64),
  ])('accepts %s', (value) => {
    expect(isReasonCode(value)).toBe(true)
  })

  it.each([
    ['lower case', 'screening_hold'],
    ['a sentence', 'The bank said no'],
    ['a leading digit', '2FA_REQUIRED'],
    ['a leading underscore', '_HOLD'],
    ['a dash', 'SCREENING-HOLD'],
    ['empty text', ''],
    ['more than 64 characters', 'X'.repeat(65)],
    ['a line break after the code', 'HOLD\n'],
  ])('refuses %s', (_, value) => {
    expect(isReasonCode(value)).toBe(false)
  })

  it('refuses anything that is not text', () => {
    for (const value of [null, undefined, 1, {}, ['HOLD']]) {
      expect(isReasonCode(value)).toBe(false)
    }
  })

  it('uses one pattern in the code and in the database', () => {
    expect(REASON_CODE_PATTERN.source).toBe(REASON_CODE_SQL_PATTERN)
  })
})
