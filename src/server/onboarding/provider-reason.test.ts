import { describe, expect, it } from 'vitest'

import {
  DECLINE_REASON_CODES,
  REFERRAL_REASONS,
} from '~domain/onboarding/application'
import { isReasonCode } from '~domain/shared/reason-code'

import {
  providerReasonOf,
  reasonFromProvider,
  referralReasonOf,
} from './provider-reason'

describe('reasonFromProvider', () => {
  it.each(DECLINE_REASON_CODES)('keeps the decline reason %s', (code) => {
    expect(reasonFromProvider('declined', code)).toEqual({
      reason: code,
      providerReason: null,
    })
  })

  it.each([
    'PROVIDER_UNAVAILABLE',
    'PROVIDER_TIMEOUT',
    'PROVIDER_REJECTED',
    'PROVIDER_INVALID_REQUEST',
    'PROVIDER_UNKNOWN',
  ])('keeps the failure code %s', (code) => {
    expect(reasonFromProvider('failed', code)).toEqual({
      reason: code,
      providerReason: null,
    })
  })

  it.each([
    ['declined', 'The document is too blurry to read'],
    ['declined', 'FACE_MISMATCH_V2'],
    ['declined', 'document_unreadable'],
    ['failed', 'Workspace suspended: contact your account manager'],
    ['failed', 'VENDOR_ACCOUNT_SUSPENDED'],
  ] as const)(
    'stores %s "%s" as PROVIDER_REJECTED, with the words for staff',
    (outcome, given) => {
      expect(reasonFromProvider(outcome, given)).toEqual({
        reason: 'PROVIDER_REJECTED',
        providerReason: given,
      })
    }
  )

  it('keeps no words when there were none', () => {
    for (const given of [undefined, null, '', '   ', 42, { code: 'X' }]) {
      expect(reasonFromProvider('declined', given)).toEqual({
        reason: 'PROVIDER_REJECTED',
        providerReason: null,
      })
    }
  })

  it('trims the words and keeps at most 200 characters of them', () => {
    const long = `  ${'a'.repeat(500)}  `
    const { providerReason } = reasonFromProvider('failed', long)
    expect(providerReason).toBe('a'.repeat(200))
  })

  it('always answers a code the reason columns take', () => {
    for (const given of [
      'R01-NSF',
      'ünïcode',
      'x'.repeat(100),
      'A'.repeat(65),
    ]) {
      for (const outcome of ['declined', 'failed'] as const) {
        expect(isReasonCode(reasonFromProvider(outcome, given).reason)).toBe(
          true
        )
      }
    }
  })
})

describe('referralReasonOf', () => {
  it('keeps a reason on the list, and no other word of the provider', () => {
    for (const code of Object.keys(REFERRAL_REASONS)) {
      expect(isReasonCode(code)).toBe(true)
      expect(referralReasonOf(code)).toBe(code)
    }
    for (const given of [undefined, null, '', 'J. Doe', 'toString', 7]) {
      expect(referralReasonOf(given)).toBe('REFERRED_TO_REVIEW')
    }
  })
})

describe('providerReasonOf', () => {
  it("reads the provider's words from a move's detail, and nothing else", () => {
    expect(providerReasonOf({ providerReason: 'proof_of_address' })).toBe(
      'proof_of_address'
    )
    for (const detail of [{}, null, undefined, 'x', { providerReason: 7 }]) {
      expect(providerReasonOf(detail)).toBeNull()
    }
  })
})
