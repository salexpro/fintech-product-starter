import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  areaPath,
  linePath,
  nearestPoint,
  niceTicks,
  PLOT_BOX,
  plotOf,
  type ChartPoint,
} from './chart'

/** One value for each day of March. */
const daily = (...values: string[]): ChartPoint[] =>
  values.map((value, index) => ({
    at: new Date(Date.UTC(2026, 2, 1 + index)).toISOString(),
    value,
  }))

describe('niceTicks', () => {
  it.each([
    // Shares, a total, a fall below zero
    [127.2, 131.9, ['128', '130']],
    [18.31, 18.74, ['18.4', '18.6']],
    [12_040.11, 14_966.02, ['13000', '14000']],
    [-240, 310, ['-200', '0', '200']],
    [0, 0.0009, ['0.0000', '0.0005']],
  ])('between %d and %d stand %j', (low, high, expected) => {
    expect(niceTicks(low, high, 3).map(({ value }) => value)).toEqual(expected)
  })

  it('has none without room between the two, and none when none is asked for', () => {
    expect(niceTicks(5, 5, 3)).toEqual([])
    expect(niceTicks(1, 9, 0)).toEqual([])
  })

  it('writes what it draws, in even steps, for any two values', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -9_000_000, max: 9_000_000 }),
        fc.integer({ min: 1, max: 9_000_000 }),
        fc.constantFrom(1, 100, 10_000),
        (from, span, part) => {
          const [low, high] = [from / part, (from + span) / part]
          const ticks = niceTicks(low, high, 3)
          expect(ticks.length).toBeGreaterThan(0)
          expect(ticks.length).toBeLessThanOrEqual(6)
          for (const { value, at } of ticks) {
            // Short, as from whole numbers: never 127.49999999999999
            expect(value).toMatch(/^-?(0|[1-9]\d*)(\.\d{1,6})?$/)
            expect(Number(value)).toBeCloseTo(at, 6)
            expect(at).toBeGreaterThanOrEqual(low - 1e-6)
            expect(at).toBeLessThanOrEqual(high + 1e-6)
          }
          const steps = ticks
            .slice(1)
            .map(({ at }, index) => at - ticks[index].at)
          for (const step of steps) expect(step).toBeCloseTo(steps[0], 6)
        }
      )
    )
  })
})

describe('plotOf', () => {
  it('goes from the left edge to the right, with the higher value higher', () => {
    const { points } = plotOf(daily('10.00', '30.00', '20.00'))
    expect(points.map(({ x }) => x)).toEqual([0, 0.5, 1])
    const [low, high, middle] = points.map(({ y }) => y)
    expect(high).toBeLessThan(middle)
    expect(middle).toBeLessThan(low)
    // Neither end of the line touches the edge it is next to
    expect(high).toBeGreaterThan(0)
    expect(low).toBeLessThan(1)
    expect(middle).toBeCloseTo(0.5)
  })

  it('stands by the time that passed, not by the count of points', () => {
    const [first, second, , last] = daily('1', '2', '3', '4')
    expect(plotOf([first, second, last]).points[1].x).toBeCloseTo(1 / 3)
  })

  it('draws values below zero like any others', () => {
    const { points, ticks } = plotOf(daily('-120.00', '80.00', '-20.00'))
    expect(points[2].y).toBeCloseTo(0.5)
    expect(points[0].y).toBeGreaterThan(points[1].y)
    const zero = ticks.find(({ value }) => value === '0')
    expect(zero?.y).toBeGreaterThan(points[1].y)
    expect(zero?.y).toBeLessThan(points[2].y)
  })

  it.each(['250.00', '0.00', '-75.10'])(
    'runs a line that never moves from %s through the middle',
    (value) => {
      const { points, ticks } = plotOf(daily(value, value, value))
      expect(points.map(({ y }) => y)).toEqual([0.5, 0.5, 0.5])
      // One mark, and it says the value itself
      expect(ticks).toEqual([{ value, y: 0.5 }])
    }
  )

  it('puts one value alone at the end, where now is', () => {
    const { points, ticks } = plotOf(daily('42.00'))
    expect(points).toEqual([{ x: 1, y: 0.5 }])
    expect(ticks).toEqual([{ value: '42.00', y: 0.5 }])
  })

  it('has nothing to draw without a value', () => {
    expect(plotOf([])).toEqual({ points: [], ticks: [] })
  })

  it('keeps every point and every mark inside the plot, for any values', () => {
    const value = fc
      .integer({ min: -10_000_000, max: 10_000_000 })
      .map((cents) => (cents / 100).toFixed(2))
    fc.assert(
      fc.property(
        fc.array(value, { minLength: 1, maxLength: 28 }),
        (values) => {
          const { points, ticks } = plotOf(daily(...values))
          for (const { x, y } of [
            ...points,
            ...ticks.map(({ y }) => ({ x: 0, y })),
          ]) {
            expect(x).toBeGreaterThanOrEqual(0)
            expect(x).toBeLessThanOrEqual(1)
            expect(y).toBeGreaterThan(0)
            expect(y).toBeLessThan(1)
          }
        }
      )
    )
  })
})

describe('the paths', () => {
  const points = [
    { x: 0, y: 0.25 },
    { x: 0.5, y: 0.1 },
    { x: 1, y: 0.75 },
  ]

  it('goes through every point, in the box that stretches', () => {
    expect(PLOT_BOX).toBe(1000)
    expect(linePath(points)).toBe('M0 250L500 100L1000 750')
  })

  it('closes the area along the bottom', () => {
    expect(areaPath(points)).toBe('M0 250L500 100L1000 750L1000 1000L0 1000Z')
  })

  it('draws one value as a level line over the whole width', () => {
    const one = [{ x: 1, y: 0.5 }]
    expect(linePath(one)).toBe('M0 500L1000 500')
    expect(areaPath(one)).toBe('M0 500L1000 500L1000 1000L0 1000Z')
  })

  it('is empty without points', () => {
    expect(linePath([])).toBe('')
    expect(areaPath([])).toBe('')
  })
})

describe('nearestPoint', () => {
  const points = [0, 0.2, 0.9, 1].map((x) => ({ x, y: 0 }))

  it.each([
    [-0.4, 0],
    [0.09, 0],
    [0.11, 1],
    [0.54, 1],
    [0.56, 2],
    [2, 3],
  ])('at %d is point %d', (along, index) => {
    expect(nearestPoint(points, along)).toBe(index)
  })
})
