import { describe, expect, it } from 'vitest'

import { latestConversionsQueryOptions } from '~components/activity/activity-queries'
import { ApiError } from '~lib/api/errors'
import { POLL_FAST_MS, POLL_SLOWEST_MS } from '~lib/api/polling'

import {
  conversionRefetchInterval,
  firstConversionsQueryOptions,
} from './queries'

const now = Date.parse('2026-03-01T10:30:00.000Z')

const answer = (state: string, lastStepAt: string) => ({
  conversion: {
    state,
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:29:59.000Z',
  },
  timeline: [{ at: lastStepAt }],
})

describe('the first conversions', () => {
  it('are the ones the page brings', () => {
    expect(firstConversionsQueryOptions.queryKey).toEqual(
      latestConversionsQueryOptions.queryKey
    )
  })
})

describe('conversionRefetchInterval', () => {
  it('slows with the time since the conversion last moved, and stops once final', () => {
    expect(
      conversionRefetchInterval(
        {
          state: {
            data: answer('submitted', '2026-03-01T10:29:50.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(POLL_FAST_MS)
    expect(
      conversionRefetchInterval(
        {
          state: {
            data: answer('submitted', '2026-03-01T10:00:00.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(POLL_SLOWEST_MS)
    expect(
      conversionRefetchInterval(
        {
          state: {
            data: answer('confirmed', '2026-03-01T10:29:50.000Z'),
            error: null,
          },
        },
        now
      )
    ).toBe(false)
  })

  it('stops after a 4xx', () => {
    const gone = new ApiError(404, {
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'NOT_FOUND',
      detail: 'No.',
    })
    expect(
      conversionRefetchInterval(
        { state: { data: undefined, error: gone } },
        now
      )
    ).toBe(false)
  })
})
