import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { reasonFromProvider, TRANSFER_REASONS } from './reasons'

describe('a reason a provider gives', () => {
  it('keeps a code the product knows, with nothing more to note', () => {
    expect(reasonFromProvider('returned', 'RETURNED_BY_BANK')).toEqual({
      reason: TRANSFER_REASONS.returned_by_bank,
      providerReason: null,
    })
    expect(reasonFromProvider('failed', 'SEND_FAILED_ON_NETWORK')).toEqual({
      reason: TRANSFER_REASONS.send_failed_on_network,
      providerReason: null,
    })
  })

  it('maps anything else to a code of ours, and keeps the words for staff', () => {
    expect(reasonFromProvider('returned', 'R01-NSF')).toEqual({
      reason: TRANSFER_REASONS.returned_by_bank,
      providerReason: 'R01-NSF',
    })
    expect(reasonFromProvider('failed', 'account closed')).toEqual({
      reason: TRANSFER_REASONS.provider_failed,
      providerReason: 'account closed',
    })
    // Upper snake case is not enough: a code we do not know is mapped too
    expect(reasonFromProvider('failed', 'INSUFFICIENT_FUNDS')).toEqual({
      reason: TRANSFER_REASONS.provider_failed,
      providerReason: 'INSUFFICIENT_FUNDS',
    })
  })

  it('does not take a code meant for the other outcome', () => {
    expect(reasonFromProvider('failed', 'RETURNED_BY_BANK')).toEqual({
      reason: TRANSFER_REASONS.provider_failed,
      providerReason: 'RETURNED_BY_BANK',
    })
  })

  it('gives a code when the provider gave none', () => {
    expect(reasonFromProvider('returned', undefined)).toEqual({
      reason: TRANSFER_REASONS.returned_by_bank,
      providerReason: null,
    })
    expect(reasonFromProvider('failed', '   ')).toEqual({
      reason: TRANSFER_REASONS.provider_failed,
      providerReason: null,
    })
  })

  it('cuts a long answer down before it is stored', () => {
    const { providerReason } = reasonFromProvider('failed', 'x'.repeat(1000))
    expect(providerReason).toHaveLength(200)
  })

  it('always answers a reason the columns accept', () => {
    for (const given of ['R01-NSF', '', 'a\u0000b', '\u{1F4A5}', 'ok']) {
      for (const outcome of ['returned', 'failed'] as const) {
        expect(isReasonCode(reasonFromProvider(outcome, given).reason)).toBe(
          true
        )
      }
    }
  })
})
