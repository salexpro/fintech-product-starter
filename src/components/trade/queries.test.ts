import { describe, expect, it } from 'vitest'

import { ApiError } from '~lib/api/errors'
import { POLL_FAST_MS, POLL_SLOW_MS, POLL_SLOWEST_MS } from '~lib/api/polling'

import { orderRefetchInterval, quoteRefetchInterval } from './queries'

const now = Date.parse('2026-03-01T10:30:00.000Z')

const answer = (
  state: string,
  lastStepAt: string,
  updatedAt = '2026-03-01T10:29:59.000Z'
) => ({
  order: { state, createdAt: '2026-03-01T10:00:00.000Z', updatedAt },
  timeline: [{ at: '2026-03-01T10:00:00.000Z' }, { at: lastStepAt }],
})

const problem = (status: number) =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'Error',
    status,
    code: 'X',
    detail: 'No.',
  })

describe('orderRefetchInterval', () => {
  it('slows with the time since the order last moved, not since its row was touched', () => {
    // The sweeper touches the row every minute; only a step is a move
    expect(
      orderRefetchInterval(
        {
          state: {
            data: answer('submitted', '2026-03-01T10:29:30.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(POLL_FAST_MS)
    expect(
      orderRefetchInterval(
        {
          state: {
            data: answer('submitted', '2026-03-01T10:25:00.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(POLL_SLOW_MS)
    expect(
      orderRefetchInterval(
        {
          state: {
            data: answer('submitted', '2026-03-01T10:00:00.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(POLL_SLOWEST_MS)
  })

  it('stops once the order is final, and after an answer that will not change', () => {
    expect(
      orderRefetchInterval(
        {
          state: {
            data: answer('filled', '2026-03-01T10:29:59.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(false)
    expect(
      orderRefetchInterval(
        { state: { data: undefined, error: problem(404) } },
        now
      )
    ).toBe(false)
    // A server error may pass: keep asking
    expect(
      orderRefetchInterval(
        { state: { data: undefined, error: problem(503) } },
        now
      )
    ).toBe(POLL_FAST_MS)
  })
})

describe('quoteRefetchInterval', () => {
  it('asks once per price, and stops after a 4xx', () => {
    expect(quoteRefetchInterval({ state: { error: null } })).toBeGreaterThan(0)
    expect(quoteRefetchInterval({ state: { error: problem(422) } })).toBe(false)
    expect(
      quoteRefetchInterval({ state: { error: problem(503) } })
    ).toBeGreaterThan(0)
  })
})
