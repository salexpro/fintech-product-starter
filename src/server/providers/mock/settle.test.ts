import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parseServerEnv } from '~server/env'

import { mockSettlement, mockSettlementAt, mockSettleSeconds } from './settle'

const submittedAt = new Date('2026-03-01T10:00:00.000Z')
const after = (seconds: number) =>
  new Date(submittedAt.getTime() + seconds * 1000)

describe('mockSettlement', () => {
  it('is pending until the delay has passed', () => {
    expect(
      mockSettlement({ submittedAt, now: after(5), delaySeconds: 20 })
    ).toEqual({
      settled: false,
      settlesAt: after(20),
      remainingMs: 15_000,
    })
  })

  it('settles at the very moment the delay ends, and stays settled', () => {
    for (const seconds of [20, 21, 86_400]) {
      expect(
        mockSettlement({ submittedAt, now: after(seconds), delaySeconds: 20 })
      ).toEqual({ settled: true, settlesAt: after(20), remainingMs: 0 })
    }
  })

  it('settles at once with a delay of zero', () => {
    expect(
      mockSettlement({ submittedAt, now: submittedAt, delaySeconds: 0 })
    ).toEqual({ settled: true, settlesAt: submittedAt, remainingMs: 0 })
  })

  it('is pending for a clock that is behind the submission', () => {
    expect(
      mockSettlement({ submittedAt, now: after(-60), delaySeconds: 20 })
    ).toMatchObject({ settled: false, remainingMs: 80_000 })
  })

  it('answers the same when asked again with the same times', () => {
    const input = { submittedAt, now: after(7), delaySeconds: 20 }
    expect(mockSettlement(input)).toEqual(mockSettlement(input))
  })

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a delay of %s',
    (delaySeconds) => {
      expect(() =>
        mockSettlement({ submittedAt, now: submittedAt, delaySeconds })
      ).toThrow(RangeError)
    }
  )

  it('refuses a time that is not one', () => {
    const invalid = new Date('not a date')
    expect(() =>
      mockSettlement({
        submittedAt: invalid,
        now: submittedAt,
        delaySeconds: 1,
      })
    ).toThrow(RangeError)
    expect(() =>
      mockSettlement({ submittedAt, now: invalid, delaySeconds: 1 })
    ).toThrow(RangeError)
  })

  it('never goes back to pending as the clock moves forward', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3_600 }),
        fc.integer({ min: -10_000, max: 4_000_000 }),
        fc.integer({ min: 0, max: 4_000_000 }),
        (delaySeconds, elapsedMs, laterMs) => {
          const at = (ms: number) => new Date(submittedAt.getTime() + ms)
          const first = mockSettlement({
            submittedAt,
            now: at(elapsedMs),
            delaySeconds,
          })
          const later = mockSettlement({
            submittedAt,
            now: at(elapsedMs + laterMs),
            delaySeconds,
          })
          expect(first.settled).toBe(elapsedMs >= delaySeconds * 1000)
          if (first.settled) expect(later.settled).toBe(true)
          expect(later.remainingMs).toBeLessThanOrEqual(first.remainingMs)
          expect(first.settled).toBe(first.remainingMs === 0)
        }
      )
    )
  })
})

describe('the configured delay', () => {
  it('defaults to twenty seconds', () => {
    expect(parseServerEnv({}).MOCK_SETTLE_SECONDS).toBe(20)
    expect(mockSettleSeconds()).toBe(20)
  })

  it('takes zero, for tests, and a whole number up to an hour', () => {
    expect(
      parseServerEnv({ MOCK_SETTLE_SECONDS: '0' }).MOCK_SETTLE_SECONDS
    ).toBe(0)
    expect(
      parseServerEnv({ MOCK_SETTLE_SECONDS: '3600' }).MOCK_SETTLE_SECONDS
    ).toBe(3600)
  })

  it.each(['-1', '3601', '1.5', 'soon'])('refuses %s', (value) => {
    expect(() => parseServerEnv({ MOCK_SETTLE_SECONDS: value })).toThrow(
      /MOCK_SETTLE_SECONDS: must be a whole number from 0 to 3600/
    )
  })

  it('is what mockSettlementAt uses unless it is given another', () => {
    expect(mockSettlementAt(submittedAt, after(19)).settled).toBe(false)
    expect(mockSettlementAt(submittedAt, after(20)).settled).toBe(true)
    expect(mockSettlementAt(submittedAt, after(1), 0).settled).toBe(true)
  })
})
