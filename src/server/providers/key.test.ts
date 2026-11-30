import { describe, expect, it } from 'vitest'

import { providerKey } from './key'

describe('providerKey', () => {
  it('names the step and the record, never an event', () => {
    const transferId = '0b9f0c3e-6a52-4c1e-9a0e-3f1d2c4b5a69'
    expect(providerKey('payout', transferId)).toBe(`payout:${transferId}`)
    expect(providerKey('kyc-session', 'app_1', '2')).toBe('kyc-session:app_1:2')
  })

  it('gives the same key for the same step, whoever asks and however often', () => {
    expect(providerKey('order-submit', 'ord_1')).toBe(
      providerKey('order-submit', 'ord_1')
    )
    expect(providerKey('order-submit', 'ord_1')).not.toBe(
      providerKey('order-cancel', 'ord_1')
    )
  })

  it.each([
    ['no record', () => providerKey('payout')],
    ['an empty step', () => providerKey('', 'tr_1')],
    ['a step in capitals', () => providerKey('Payout', 'tr_1')],
    ['a step with a colon', () => providerKey('pay:out', 'tr_1')],
    ['an empty id', () => providerKey('payout', '')],
    // a:b + c and a + b:c would give one key for two records
    ['an id with a colon', () => providerKey('payout', 'a:b')],
  ])('refuses %s', (_, call) => {
    expect(call).toThrow()
  })
})
