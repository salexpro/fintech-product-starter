import { describe, expect, it } from 'vitest'

import { conversionButtonState } from '~domain/conversions/conversion'

import {
  availableCents,
  availableText,
  conversionFacts,
  conversionRequestOf,
  readCents,
} from './conversion-facts'

const balances = [
  { asset: { code: 'USD' }, available: '250.00' },
  { asset: { code: 'ACUSD' }, available: '40.123456' },
]

describe('the convert form', () => {
  it('reads what was typed as cents', () => {
    expect(readCents('12.5')).toBe(12_50n)
    expect(readCents('12.')).toBe(12_00n)
    expect(readCents('')).toBeNull()
    expect(readCents('1.005')).toBeNull()
  })

  it('counts dollars for a mint, and whole cents of ACUSD for a burn', () => {
    expect(availableCents('mint', balances)).toBe(250_00n)
    expect(availableCents('burn', balances)).toBe(40_12n)
    expect(availableCents('burn', [balances[0]])).toBe(0n)
    expect(availableText('burn', balances)).toBe('40.12')
    expect(availableText('mint', null)).toBeUndefined()
  })

  it('gives the button the facts it needs', () => {
    const facts = conversionFacts(
      { direction: 'burn', amount: '40.12' },
      { balances, mayConvert: true, submitting: false }
    )
    expect(facts).toEqual({
      direction: 'burn',
      mayConvert: true,
      loadFailed: false,
      loaded: true,
      cents: 40_12n,
      available: 40_12n,
      submitting: false,
    })
    expect(conversionButtonState(facts)).toBe('ready')
    expect(
      conversionButtonState(
        conversionFacts(
          { direction: 'burn', amount: '40.13' },
          { balances, mayConvert: true, submitting: false }
        )
      )
    ).toBe('insufficient_funds')
    expect(
      conversionButtonState(
        conversionFacts(
          { direction: 'burn', amount: '40.12' },
          {
            balances: null,
            mayConvert: true,
            loadFailed: true,
            submitting: false,
          }
        )
      )
    ).toBe('load_failed')
    expect(
      conversionButtonState(
        conversionFacts(
          { direction: 'mint', amount: '5' },
          { balances: null, mayConvert: true, submitting: false }
        )
      )
    ).toBe('loading')
  })

  it('sends the amount without a point at the end', () => {
    expect(conversionRequestOf({ direction: 'mint', amount: '20.' })).toEqual({
      direction: 'mint',
      amount: '20',
    })
  })
})
