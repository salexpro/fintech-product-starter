import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { LONGEST_USUAL_SETTLEMENT, usualSettlement } from './settlement'

const DAY_MS = 24 * 3_600_000

describe('usualSettlement', () => {
  it.each([
    ['a Monday', '2026-03-02T15:30:00Z', '2026-03-03'],
    ['a Thursday', '2026-03-05T20:59:59Z', '2026-03-06'],
    ['a Friday', '2026-03-06T15:30:00Z', '2026-03-09'],
    ['a Saturday', '2026-03-07T15:30:00Z', '2026-03-09'],
    ['a Sunday', '2026-03-08T15:30:00Z', '2026-03-09'],
    // The day is the one in New York: 19:30 on Thursday, and on Sunday
    ['a Thursday evening', '2026-03-06T00:30:00Z', '2026-03-06'],
    ['a Sunday evening', '2026-03-09T00:30:00Z', '2026-03-09'],
    [
      'the day before a holiday, which it does not know',
      '2026-12-31T17:00:00Z',
      '2027-01-01',
    ],
  ])('settles what was traded on %s on the next weekday', (_, at, day) => {
    expect(usualSettlement(new Date(at))).toEqual(new Date(`${day}T14:00:00Z`))
  })

  it('is always later than the trade, and never later than the longest', () => {
    const years = { min: Date.UTC(2025, 0, 1), max: Date.UTC(2031, 0, 1) }
    fc.assert(
      fc.property(fc.integer(years), (at) => {
        const wait = usualSettlement(new Date(at)).getTime() - at
        expect(wait).toBeGreaterThan(0)
        expect(wait).toBeLessThan(LONGEST_USUAL_SETTLEMENT * DAY_MS)
      }),
      { numRuns: 2_000 }
    )
  })
})
