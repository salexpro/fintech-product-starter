import { describe, expect, it } from 'vitest'

import { ApiError } from './errors'
import {
  pollInterval,
  POLL_FAST_MS,
  POLL_SLOW_MS,
  POLL_SLOWEST_MS,
  showsLoadError,
  stopOnClientError,
} from './polling'

const SECOND = 1000
const MINUTE = 60 * SECOND
const changed = new Date('2026-03-01T10:00:00.000Z')
const after = (ms: number) => changed.getTime() + ms

describe('pollInterval', () => {
  it('stops for a record that is final', () => {
    expect(
      pollInterval({ isFinal: true, lastChangedAt: changed, now: after(0) })
    ).toBe(false)
  })

  it('asks every 2 seconds for the first minute after the last change', () => {
    for (const age of [0, 30 * SECOND, MINUTE - 1]) {
      expect(
        pollInterval({
          isFinal: false,
          lastChangedAt: changed,
          now: after(age),
        })
      ).toBe(2 * SECOND)
    }
    expect(POLL_FAST_MS).toBe(2 * SECOND)
  })

  it('backs off to 30 seconds, then to 60 seconds', () => {
    const at = (age: number) =>
      pollInterval({ isFinal: false, lastChangedAt: changed, now: after(age) })
    expect(at(MINUTE)).toBe(30 * SECOND)
    expect(at(9 * MINUTE)).toBe(30 * SECOND)
    expect(at(10 * MINUTE)).toBe(60 * SECOND)
    // A transfer in review for days asks once a minute, not every 2 s
    expect(at(3 * 24 * 60 * MINUTE)).toBe(60 * SECOND)
    expect([POLL_SLOW_MS, POLL_SLOWEST_MS]).toEqual([30 * SECOND, 60 * SECOND])
  })

  it('reads the time of the last change as the API sends it', () => {
    expect(
      pollInterval({
        isFinal: false,
        lastChangedAt: changed.toISOString(),
        now: new Date(after(2 * MINUTE)),
      })
    ).toBe(30 * SECOND)
  })

  it('asks fast while it knows no time, or a time ahead of its clock', () => {
    for (const lastChangedAt of [undefined, null, 'not a time']) {
      expect(
        pollInterval({ isFinal: false, lastChangedAt, now: after(0) })
      ).toBe(2 * SECOND)
    }
    expect(
      pollInterval({
        isFinal: false,
        lastChangedAt: changed,
        now: after(-5 * MINUTE),
      })
    ).toBe(2 * SECOND)
  })
})

describe('stopOnClientError', () => {
  it('stops on a 4xx: asking again gets the same answer', () => {
    for (const status of [400, 401, 403, 404, 409, 410, 422]) {
      expect(stopOnClientError(new ApiError(status, null))).toBe(true)
    }
  })

  it('keeps asking after a 5xx, a lost connection, or an answer that says wait', () => {
    for (const error of [
      new ApiError(500, null),
      new ApiError(503, null),
      new ApiError(408, null),
      new ApiError(429, null),
      new TypeError('Failed to fetch'),
      null,
      undefined,
    ]) {
      expect(stopOnClientError(error)).toBe(false)
    }
  })
})

describe('showsLoadError', () => {
  it('shows the error card only when there is nothing to show instead', () => {
    expect(showsLoadError({ isError: true, data: undefined })).toBe(true)
    // A background poll failed: keep the record on screen
    expect(showsLoadError({ isError: true, data: { id: 'tr_1' } })).toBe(false)
    expect(showsLoadError({ isError: false, data: undefined })).toBe(false)
    expect(showsLoadError({ isError: true, data: null })).toBe(false)
  })
})
