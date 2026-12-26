import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { barScale } from './scale'

const bars = (...pairs: [up: number, down: number][]) =>
  pairs.map(([up, down]) => ({ up, down }))

describe('barScale', () => {
  it('has round marks past the highest bar of each side, and zero', () => {
    expect(barScale(bars([1_800, 300], [950, 700])).ticks).toEqual([
      2_000, 1_000, 0, -1_000,
    ])
    expect(barScale(bars([12, 0], [31, 0])).ticks).toEqual([40, 20, 0])
  })

  it('measures both sides by one scale', () => {
    const { at } = barScale(bars([1_800, 700]))
    const up = at(0) - at(500)
    expect(at(-500) - at(0)).toBeCloseTo(up)
    expect(up).toBeGreaterThan(0)
  })

  it('gives a side without bars no room', () => {
    expect(barScale(bars([0, 90], [0, 20])).at(0)).toBe(0)
    expect(barScale(bars([90, 0], [20, 0])).at(0)).toBe(1)
  })

  it('has only the line, in the middle, when nothing moved', () => {
    const { ticks, at } = barScale(bars([0, 0], [0, 0]))
    expect(ticks).toEqual([0])
    expect(at(0)).toBe(0.5)
  })

  it('keeps every bar inside, with few marks, for any amounts', () => {
    const amount = fc.integer({ min: 0, max: 900_000_000 })
    fc.assert(
      fc.property(
        fc.array(fc.tuple(amount, amount), { minLength: 1, maxLength: 60 }),
        (pairs) => {
          const { ticks, at } = barScale(bars(...pairs))
          expect(ticks.length).toBeLessThanOrEqual(6)
          expect(ticks).toContain(0)
          for (const [up, down] of pairs) {
            expect(at(up)).toBeGreaterThanOrEqual(-1e-9)
            expect(at(-down)).toBeLessThanOrEqual(1 + 1e-9)
          }
        }
      )
    )
  })
})
