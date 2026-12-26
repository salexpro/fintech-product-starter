import { describe, expect, it } from 'vitest'

import { barsOf, changeOf, dollarTick, totalsOf } from './money'

/** The last days up to a Thursday, in UTC, each with the same amounts. */
const daysUpTo = (last: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    day: new Date(
      Date.parse(`${last}T00:00:00.000Z`) - (count - 1 - index) * 86_400_000
    )
      .toISOString()
      .slice(0, 10),
    in: '0.29',
    out: '0.20',
  }))

describe('changeOf', () => {
  it('is what it is more than yesterday, and below zero when it is less', () => {
    expect(changeOf('150.25', '100.00')).toBe('50.25')
    expect(changeOf('100.00', '150.25')).toBe('-50.25')
    expect(changeOf('100.00', '100.00')).toBe('0.00')
  })

  it('is exact for an amount a number could not hold', () => {
    expect(changeOf('90071992547409.93', '0.02')).toBe('90071992547409.91')
  })
})

describe('totalsOf', () => {
  it('adds up both sides to the cent', () => {
    // As numbers, three times 0.29 is less than 0.87
    expect(totalsOf(daysUpTo('2026-12-24', 3))).toEqual({
      in: '0.87',
      out: '0.60',
    })
    expect(totalsOf([])).toEqual({ in: '0.00', out: '0.00' })
  })
})

describe('barsOf', () => {
  const write = (amount: string) => `[${amount}]`

  it('reads each day as the one it is in UTC, with its amounts as they came', () => {
    const [yesterday, today] = barsOf(
      [
        { day: '2026-12-23', in: '1250.99', out: '30.00' },
        { day: '2026-12-24', in: '0.99', out: '0.00' },
      ],
      write
    )
    expect(yesterday).toEqual({
      id: '2026-12-23',
      // Whole dollars are enough for a height
      up: 1250,
      down: 30,
      reading: { label: 'Wed, Dec 23', up: '[1250.99]', down: '[30.00]' },
    })
    expect(today).toMatchObject({
      up: 0,
      reading: { label: 'Today, Thu, Dec 24', up: '[0.99]' },
      tick: 'Today',
    })
  })

  it('names today, and the same day of each week before', () => {
    const ticks = barsOf(daysUpTo('2026-12-24', 28), write).flatMap(
      ({ id, tick }) => (tick ? [[id, tick]] : [])
    )
    expect(ticks).toEqual([
      ['2026-12-03', 'Dec 3'],
      ['2026-12-10', 'Dec 10'],
      ['2026-12-17', 'Dec 17'],
      ['2026-12-24', 'Today'],
    ])
  })
})

describe('dollarTick', () => {
  it('writes a mark of the axis short', () => {
    expect(dollarTick(0)).toBe('$0')
    expect(dollarTick(500)).toBe('$500')
    expect(dollarTick(5000)).toBe('$5K')
  })

  it('never rounds one: it stands on its line', () => {
    expect([0.5, 2.5, 7.5].map(dollarTick)).toEqual(['$0.50', '$2.50', '$7.50'])
    expect([2500, 1_250_000].map(dollarTick)).toEqual(['$2.5K', '$1.25M'])
  })
})
