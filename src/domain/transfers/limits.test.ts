import { describe, expect, it } from 'vitest'

import {
  checkTransferAmount,
  limitsFor,
  limitsHint,
  TRANSFER_LIMITS,
} from './limits'
import { TRANSFER_KINDS } from './transfer'

describe('the limits of one transfer', () => {
  it('are whole cents, with the smallest below the largest', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const limits of Object.values(TRANSFER_LIMITS[kind])) {
        expect(typeof limits.min).toBe('bigint')
        expect(limits.min).toBeGreaterThan(0n)
        expect(limits.min).toBeLessThan(limits.max)
      }
    }
  })

  it('are offered for bank transfers in dollars both ways', () => {
    expect(limitsFor('deposit', 'USD')).toEqual({
      min: 1_00n,
      max: 25_000_00n,
    })
    expect(limitsFor('withdrawal', 'USD')).toEqual({
      min: 1_00n,
      max: 10_000_00n,
    })
  })

  it('take the smallest and the largest amount, and nothing outside', () => {
    expect(checkTransferAmount('deposit', 'USD', 1_00n)).toEqual({ ok: true })
    expect(checkTransferAmount('deposit', 'USD', 25_000_00n)).toEqual({
      ok: true,
    })
    expect(checkTransferAmount('deposit', 'USD', 99n)).toEqual({
      ok: false,
      code: 'TOO_SMALL',
      message: 'The smallest deposit is $1.00.',
    })
    expect(checkTransferAmount('withdrawal', 'USD', 10_000_01n)).toEqual({
      ok: false,
      code: 'TOO_LARGE',
      message: 'The largest withdrawal is $10,000.00.',
    })
  })

  it('write amounts as people read them: grouped, with the decimals shown for the asset', () => {
    expect(checkTransferAmount('deposit', 'USD', 25_000_01n)).toMatchObject({
      message: 'The largest deposit is $25,000.00.',
    })
    expect(
      checkTransferAmount('withdrawal', 'ACUSD', 10_000_000001n)
    ).toMatchObject({ message: 'The largest withdrawal is 10,000.00 ACUSD.' })
  })

  it('say the limits up front, before a person breaks one', () => {
    expect(limitsHint('deposit', 'USD')).toBe(
      'From $1.00 to $25,000.00 per deposit.'
    )
    expect(limitsHint('withdrawal', 'USD')).toBe(
      'From $1.00 to $10,000.00 per withdrawal.'
    )
    expect(limitsHint('withdrawal', 'ACUSD')).toBe(
      'From 1.00 ACUSD to 10,000.00 ACUSD per withdrawal.'
    )
    expect(limitsHint('deposit', 'ACUSD')).toBeNull()
  })

  it('refuse zero and a pair that is not offered', () => {
    expect(checkTransferAmount('withdrawal', 'USD', 0n)).toMatchObject({
      ok: false,
      code: 'TOO_SMALL',
    })
    expect(checkTransferAmount('deposit', 'ACUSD', 5_000000n)).toMatchObject({
      ok: false,
      code: 'NOT_OFFERED',
    })
  })
})
