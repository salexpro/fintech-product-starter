import { describe, expect, it } from 'vitest'

import { inCents, MONEY_DAYS, moneyWindow, utcDayOf } from './money-days'

describe('moneyWindow', () => {
  it('ends today, in UTC, and has every day once', () => {
    const window = moneyWindow(new Date('2026-03-02T09:30:00.000Z'), 4)
    expect(window.days).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ])
    expect(window.from.toISOString()).toBe('2026-02-27T00:00:00.000Z')
    expect(window.today.toISOString()).toBe('2026-03-02T00:00:00.000Z')
    expect(window.thisTimeYesterday.toISOString()).toBe(
      '2026-03-01T09:30:00.000Z'
    )
  })

  it('is on the day it is in UTC, also when it is another one where the reader is', () => {
    // Half past eleven at night in New York is the next day at the bank
    const late = new Date('2026-03-01T23:30:00-05:00')
    expect(utcDayOf(late)).toBe('2026-03-02')
    expect(moneyWindow(late, 1).days).toEqual(['2026-03-02'])
  })

  it('has four weeks when it is not told otherwise, over the change of a clock too', () => {
    const { days } = moneyWindow(new Date('2026-04-05T00:00:00.000Z'))
    expect(days).toHaveLength(MONEY_DAYS)
    expect(new Set(days).size).toBe(MONEY_DAYS)
    expect(days.at(-1)).toBe('2026-04-05')
  })
})

describe('inCents', () => {
  it('counts one ACUSD as one dollar, and rounds half a cent up', () => {
    expect(inCents('USD', 10_50n)).toBe(10_50n)
    expect(inCents('ACUSD', 10_500_000n)).toBe(10_50n)
    expect(inCents('ACUSD', 10_504_999n)).toBe(10_50n)
    expect(inCents('ACUSD', 10_505_000n)).toBe(10_51n)
  })

  it('refuses a share, and an asset it does not know', () => {
    expect(() => inCents('ACME', 1n)).toThrow(RangeError)
    expect(() => inCents('EUR', 1n)).toThrow(RangeError)
  })
})
