import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  CHART_RANGE_MS,
  CHART_RANGES,
  chartMoments,
  isChartRange,
  momentsOf,
} from './history'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const now = new Date('2026-03-01T10:07:23.250Z')
const ranges = fc.constantFrom(...CHART_RANGES)
// Any moment from 1971 to 2100
const times = fc
  .integer({ min: 365 * DAY, max: 4_100_000_000_000 })
  .map((ms) => new Date(ms))

describe('chartMoments', () => {
  it('takes whole steps of the clock, from a full range ago to the last one', () => {
    expect(chartMoments('1D', now)).toEqual({
      from: new Date('2026-02-28T10:00:00.000Z'),
      to: new Date('2026-03-01T10:00:00.000Z'),
      points: 145,
    })
    expect(chartMoments('1W', now)).toEqual({
      from: new Date('2026-02-22T10:00:00.000Z'),
      to: new Date('2026-03-01T10:00:00.000Z'),
      points: 169,
    })
    expect(chartMoments('1M', now)).toEqual({
      from: new Date('2026-01-30T08:00:00.000Z'),
      to: new Date('2026-03-01T08:00:00.000Z'),
      points: 181,
    })
    expect(chartMoments('3M', now)).toEqual({
      from: new Date('2025-12-01T00:00:00.000Z'),
      to: new Date('2026-03-01T00:00:00.000Z'),
      points: 181,
    })
  })

  it('starts a full range before now or up to a step earlier, whenever it is asked', () => {
    fc.assert(
      fc.property(ranges, times, (range, at) => {
        const { from, to, points } = chartMoments(range, at)!
        const step = (to.getTime() - from.getTime()) / (points - 1)
        const early = at.getTime() - CHART_RANGE_MS[range] - from.getTime()
        expect(early).toBeGreaterThanOrEqual(0)
        expect(early).toBeLessThan(step)
        // And ends less than a step before now, never after it
        const left = at.getTime() - to.getTime()
        expect(left).toBeGreaterThanOrEqual(0)
        expect(left).toBeLessThan(step)
        expect(to.getTime() % step).toBe(0)
      })
    )
  })

  it('gives two charts asked for within one step the same past', () => {
    const later = new Date(now.getTime() + 2 * MINUTE)
    expect(chartMoments('1D', later)).toEqual(chartMoments('1D', now))
  })

  it('begins when there first was something, with finer steps for a shorter time', () => {
    // Two hours and a bit: a step each minute
    const since = new Date('2026-03-01T08:01:40.000Z')
    expect(chartMoments('3M', now, since)).toEqual({
      from: new Date('2026-03-01T08:02:00.000Z'),
      to: new Date('2026-03-01T10:07:00.000Z'),
      points: 126,
    })
    // Two days: a step every half an hour
    const twoDays = new Date('2026-02-27T10:15:00.000Z')
    expect(chartMoments('1M', now, twoDays)).toEqual({
      from: new Date('2026-02-27T10:30:00.000Z'),
      to: new Date('2026-03-01T10:00:00.000Z'),
      points: 96,
    })
  })

  it('takes no notice of a beginning before the range', () => {
    const since = new Date('2025-01-01T00:00:00.000Z')
    expect(chartMoments('1W', now, since)).toEqual(chartMoments('1W', now))
  })

  it('has nothing to show when no whole step has passed since the beginning', () => {
    const since = new Date(now.getTime() - 10_000)
    expect(chartMoments('1W', now, since)).toBeNull()
  })

  it('never takes more than 181 points, and none before the beginning', () => {
    fc.assert(
      fc.property(
        ranges,
        times,
        fc.integer({ min: 0, max: 200 * DAY }),
        (range, at, age) => {
          const since = new Date(at.getTime() - age)
          const moments = chartMoments(range, at, since)
          if (moments === null) {
            expect(age).toBeLessThan(MINUTE)
            return
          }
          const all = momentsOf(moments)
          expect(all.length).toBeLessThanOrEqual(181)
          expect(all.at(-1)! <= at).toBe(true)
          if (age < CHART_RANGE_MS[range]) {
            expect(all[0] >= since).toBe(true)
          }
        }
      )
    )
  })
})

describe('momentsOf', () => {
  it('spreads them evenly, with both ends', () => {
    const from = new Date('2026-03-01T00:00:00.000Z')
    const to = new Date('2026-03-01T01:00:00.000Z')
    expect(
      momentsOf({ from, to, points: 4 }).map((at) => at.toISOString())
    ).toEqual([
      '2026-03-01T00:00:00.000Z',
      '2026-03-01T00:20:00.000Z',
      '2026-03-01T00:40:00.000Z',
      '2026-03-01T01:00:00.000Z',
    ])
    expect(momentsOf({ from, to: from, points: 1 })).toEqual([from])
  })

  it('gives whole milliseconds, in order, whatever it is asked to split', () => {
    fc.assert(
      fc.property(
        times,
        fc.integer({ min: 200, max: 90 * DAY }),
        fc.integer({ min: 2, max: 200 }),
        (from, span, points) => {
          const to = new Date(from.getTime() + span)
          const all = momentsOf({ from, to, points }).map((at) => at.getTime())
          expect(all).toHaveLength(points)
          expect(all[0]).toBe(from.getTime())
          expect(all.at(-1)).toBe(to.getTime())
          expect(all.every((ms) => Number.isInteger(ms))).toBe(true)
          expect([...all].sort((a, b) => a - b)).toEqual(all)
        }
      )
    )
  })

  it('refuses a time that runs backwards, and a count that does not fit', () => {
    const later = new Date(now.getTime() + HOUR)
    expect(() => momentsOf({ from: later, to: now, points: 3 })).toThrow(
      RangeError
    )
    expect(() => momentsOf({ from: now, to: later, points: 1 })).toThrow(
      RangeError
    )
    expect(() => momentsOf({ from: now, to: now, points: 2 })).toThrow(
      RangeError
    )
    expect(() => momentsOf({ from: now, to: later, points: 2.5 })).toThrow(
      RangeError
    )
  })
})

describe('isChartRange', () => {
  it('knows the ranges and nothing else', () => {
    for (const range of CHART_RANGES) expect(isChartRange(range)).toBe(true)
    for (const other of ['1d', '1Y', '', null, 7]) {
      expect(isChartRange(other)).toBe(false)
    }
  })
})
