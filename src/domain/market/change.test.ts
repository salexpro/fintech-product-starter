import { describe, expect, it } from 'vitest'

import { changeBetween } from './change'

// Prices at the price scale: 1_000_000n is $100.00

describe('changeBetween', () => {
  it('says how far a price moved, and what part of it that is', () => {
    expect(changeBetween(1_000_000n, 1_012_500n)).toEqual({
      amount: 12_500n,
      bps: 125n,
    })
    expect(changeBetween(1_000_000n, 990_000n)).toEqual({
      amount: -10_000n,
      bps: -100n,
    })
    expect(changeBetween(500_000n, 500_000n)).toEqual({ amount: 0n, bps: 0n })
  })

  it('rounds the percent once, half away from zero, both ways the same', () => {
    // 0.005 percent of $100.00 is half of a hundredth of a percent
    expect(changeBetween(1_000_000n, 1_000_050n).bps).toBe(1n)
    expect(changeBetween(1_000_000n, 999_950n).bps).toBe(-1n)
    expect(changeBetween(1_000_000n, 1_000_049n).bps).toBe(0n)
  })

  it('has no percent of nothing', () => {
    expect(() => changeBetween(0n, 1n)).toThrow(RangeError)
  })
})
