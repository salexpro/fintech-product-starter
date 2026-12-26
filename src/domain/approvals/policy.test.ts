import { describe, expect, it } from 'vitest'

import { LIMIT_LEVELS } from '../limits/levels'
import {
  amountNeedsSecondPerson,
  CARRY_ON_DECIDES,
  exitNeedsSecondPerson,
  grantNeedsSecondPerson,
  levelNeedsSecondPerson,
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

describe('exitNeedsSecondPerson', () => {
  const parked = (
    parkedFrom: 'settled' | 'submitting',
    failureReason: string | null,
    amount = 100_00n
  ) => ({ asset: 'USD', amount, parkedFrom, failureReason })

  it('asks to carry on only where that decides about money', () => {
    const asks = Object.keys(CARRY_ON_DECIDES).filter((reason) =>
      exitNeedsSecondPerson('100', parked('submitting', reason), 'submitting')
    )
    expect(asks).toEqual(['LATE_RETURN_UNCOVERED', 'CUSTOMER_NOT_PAYABLE'])
    // A reason nobody has thought about yet
    for (const unknown of ['SOMETHING_NEW', null]) {
      expect(
        exitNeedsSecondPerson(
          '100',
          parked('submitting', unknown),
          'submitting'
        )
      ).toBe(true)
    }
  })

  it('asks for every end, and for nothing under the amount or when off', () => {
    const late = parked('settled', 'LATE_RETURN_UNCOVERED')
    const stuck = parked('submitting', 'PROVIDER_RETRIES_EXHAUSTED')
    expect(exitNeedsSecondPerson('100', stuck, 'failed')).toBe(true)
    expect(exitNeedsSecondPerson('100', stuck, 'settled')).toBe(true)
    expect(exitNeedsSecondPerson('100', late, 'returned')).toBe(true)
    expect(exitNeedsSecondPerson('100.01', late, 'settled')).toBe(false)
    expect(exitNeedsSecondPerson(null, late, 'settled')).toBe(false)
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

describe('levelNeedsSecondPerson', () => {
  it('asks for a raise alone, whatever the amount of the setting', () => {
    for (const from of ['0', '1000000']) {
      expect(
        LIMIT_LEVELS.filter((to) => levelNeedsSecondPerson(from, to))
      ).toEqual(['raised'])
    }
    expect(levelNeedsSecondPerson(null, 'raised')).toBe(false)
  })
})
