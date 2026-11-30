import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  backoffCeilingMs,
  backoffDelayMs,
  DEFAULT_BACKOFF,
  retryWindowMs,
} from './backoff'
import {
  aggregateLockKey,
  DEFAULT_MAX_ATTEMPTS,
  eventIdentity,
  handlerPausedSwitch,
  isEventType,
  pausedHandlerOf,
} from './events'

describe('backoffCeilingMs', () => {
  it('doubles from the base up to the cap', () => {
    const waits = [1, 2, 3, 4, 5, 9, 10, 50].map((n) => backoffCeilingMs(n))
    expect(waits).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 256_000, 300_000, 300_000,
    ])
  })

  it('takes other settings', () => {
    const options = { baseMs: 100, factor: 3, capMs: 1_000 }
    expect([1, 2, 3, 4].map((n) => backoffCeilingMs(n, options))).toEqual([
      100, 300, 900, 1_000,
    ])
  })
})

describe('backoffDelayMs', () => {
  it('lies between half the ceiling and the ceiling', () => {
    expect(backoffDelayMs(3, 0)).toBe(2_000)
    expect(backoffDelayMs(3, 0.5)).toBe(3_000)
    expect(backoffDelayMs(3, 0.999999)).toBe(3_999)
  })

  it('treats a missing or odd attempt count as the first', () => {
    expect(backoffDelayMs(0, 0)).toBe(500)
    expect(backoffDelayMs(-3, 0)).toBe(500)
  })

  it('stays inside its bounds for any input', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        (attempts, random) => {
          const ceiling = backoffCeilingMs(attempts)
          const delay = backoffDelayMs(attempts, random)
          expect(delay).toBeGreaterThanOrEqual(ceiling / 2)
          expect(delay).toBeLessThanOrEqual(ceiling)
          expect(ceiling).toBeLessThanOrEqual(DEFAULT_BACKOFF.capMs)
        }
      )
    )
  })

  it('never gets shorter from one attempt to the next, whatever the jitter', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        (attempts, first, second) => {
          // Below the cap, the least of the next wait is the most of this one
          fc.pre(backoffCeilingMs(attempts + 1) < DEFAULT_BACKOFF.capMs)
          expect(backoffDelayMs(attempts + 1, second)).toBeGreaterThanOrEqual(
            backoffDelayMs(attempts, first)
          )
        }
      )
    )
  })
})

describe('events', () => {
  it('recognises event types', () => {
    expect(isEventType('transfer.created')).toBe(true)
    expect(isEventType('conversion.mint.submitted')).toBe(true)
    for (const bad of ['transfer', 'Transfer.created', 'a..b', '.a', 'a.b ']) {
      expect(isEventType(bad)).toBe(false)
    }
  })

  it('keeps the parts of an identity apart', () => {
    const base = { type: 'a.b', key: 'k' }
    expect(
      eventIdentity({ ...base, aggregateType: 'x:y', aggregateId: 'z' })
    ).not.toBe(
      eventIdentity({ ...base, aggregateType: 'x', aggregateId: 'y:z' })
    )
    expect(aggregateLockKey('x:y', 'z')).not.toBe(aggregateLockKey('x', 'y:z'))
  })

  it('names the switch of a handler and reads it back', () => {
    const key = handlerPausedSwitch('transfer.created')
    expect(key).toBe('outbox_handler_paused:transfer.created')
    expect(pausedHandlerOf(key)).toBe('transfer.created')
    expect(pausedHandlerOf('outbox_paused')).toBeNull()
  })
})

describe('retryWindowMs', () => {
  const HOUR = 60 * 60_000

  it('keeps a failing event alive for more than an hour by default', () => {
    // An outage of a provider rarely ends in minutes. Until an event is
    // dead, the money it set aside stays where it is and moves on its own
    // once the provider is back.
    const window = retryWindowMs(DEFAULT_MAX_ATTEMPTS)
    expect(window.shortestMs).toBeGreaterThanOrEqual(HOUR)
    expect(window).toEqual({ shortestMs: 3_705_500, longestMs: 7_411_000 })
  })

  it('adds up the waits between attempts, not after the last', () => {
    const options = { baseMs: 1_000, factor: 2, capMs: 4_000 }
    // Waits after attempts 1, 2 and 3: ceilings of 1, 2 and 4 seconds
    expect(retryWindowMs(4, options)).toEqual({
      shortestMs: 3_500,
      longestMs: 7_000,
    })
    expect(retryWindowMs(1, options)).toEqual({ shortestMs: 0, longestMs: 0 })
  })
})
