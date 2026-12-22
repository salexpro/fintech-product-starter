import { describe, expect, it } from 'vitest'

import {
  amountNeedsSecondPerson,
  grantNeedsSecondPerson,
  SECOND_APPROVAL_FROM_PATTERN,
} from './policy'

describe('amountNeedsSecondPerson', () => {
  it('needs a second person from the amount, and not one cent below', () => {
    const usd = (amount: bigint) =>
      amountNeedsSecondPerson('100.00', { asset: 'USD', amount })
    expect(usd(99_99n)).toBe(false)
    expect(usd(100_00n)).toBe(true)
    expect(usd(100_01n)).toBe(true)
  })

  it('compares ACUSD at its own scale', () => {
    const acusd = (amount: bigint) =>
      amountNeedsSecondPerson('100', { asset: 'ACUSD', amount })
    expect(acusd(99_999999n)).toBe(false)
    expect(acusd(100_000000n)).toBe(true)
    // As dollars this would be far over the line
    expect(acusd(100_00n)).toBe(false)
  })

  it('is off when unset, and on for every amount at zero', () => {
    const money = { asset: 'USD', amount: 1n }
    expect(amountNeedsSecondPerson(null, money)).toBe(false)
    expect(amountNeedsSecondPerson('0', money)).toBe(true)
  })

  it('always asks for an asset it cannot compare with dollars', () => {
    for (const asset of ['ACME', 'EUR']) {
      expect(amountNeedsSecondPerson('100', { asset, amount: 1n })).toBe(true)
    }
  })
})

describe('grantNeedsSecondPerson', () => {
  it('always asks for a staff role that can act', () => {
    for (const from of ['0', '1000000']) {
      expect(grantNeedsSecondPerson(from, ['ops_reviewer'])).toBe(true)
      expect(grantNeedsSecondPerson(from, ['customer', 'ops_admin'])).toBe(true)
    }
    expect(grantNeedsSecondPerson(null, ['ops_admin'])).toBe(false)
  })

  it('does not ask for a role that changes nothing, or for none', () => {
    expect(grantNeedsSecondPerson('0', ['auditor', 'customer'])).toBe(false)
    expect(grantNeedsSecondPerson('0', [])).toBe(false)
  })
})

describe('the setting', () => {
  it('takes dollars with cents at most', () => {
    for (const good of ['0', '1000', '250.50', '0.01', '99.9']) {
      expect(SECOND_APPROVAL_FROM_PATTERN.test(good), good).toBe(true)
    }
    for (const bad of ['', '-1', '1e3', '1,000', '0.001', '01', 'off', '5\n']) {
      expect(SECOND_APPROVAL_FROM_PATTERN.test(bad), bad).toBe(false)
    }
  })
})
