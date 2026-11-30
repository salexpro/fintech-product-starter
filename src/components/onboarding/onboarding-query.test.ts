import { describe, expect, it } from 'vitest'

import type { OnboardingStatus } from '~domain/onboarding/status'
import { ApiError } from '~lib/api/errors'
import { POLL_FAST_MS, POLL_SLOW_MS, POLL_SLOWEST_MS } from '~lib/api/polling'

import {
  onboardingRefetchInterval,
  type OnboardingData,
} from './onboarding-query'

const NOW = Date.parse('2026-03-02T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const SECOND = 1000
const MINUTE = 60 * SECOND

/** A view whose last step happened `lastAt`. */
function viewOf(
  status: OnboardingStatus,
  state: NonNullable<OnboardingData['application']>['state'],
  lastAt: string
): OnboardingData {
  return {
    status,
    timeline: [
      {
        id: '1',
        state: status,
        at: lastAt,
        title: 'A step',
        tone: 'current',
      },
    ],
    application: {
      id: '0193a1f2-5b7c-7d3e-9f10-2a3b4c5d6e7f',
      state,
      answers: {
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed: false,
        expectedActivity: null,
      },
      requestedInfo: null,
      checkUrl: null,
      declineReason: null,
      submittedAt: null,
      decidedAt: null,
      createdAt: ago(MINUTE),
      // Bumped by every poll of the sweeper: not a change the person sees
      updatedAt: ago(0),
    },
  }
}

const interval = (data: OnboardingData, error: unknown = null) =>
  onboardingRefetchInterval({ data, error }, NOW)

describe('onboardingRefetchInterval', () => {
  it('asks often just after a step, and less often the longer nothing happens', () => {
    expect(
      interval(viewOf('being_checked', 'checking', ago(10 * SECOND)))
    ).toBe(POLL_FAST_MS)
    expect(interval(viewOf('being_checked', 'checking', ago(5 * MINUTE)))).toBe(
      POLL_SLOW_MS
    )
    // A reviewer may take days: a tab left open asks once a minute
    expect(
      interval(viewOf('with_reviewer', 'in_review', ago(26 * 60 * MINUTE)))
    ).toBe(POLL_SLOWEST_MS)
    // The check waits for the person on the provider's page
    expect(
      interval(viewOf('in_progress', 'hosted_check', ago(20 * MINUTE)))
    ).toBe(POLL_SLOWEST_MS)
  })

  it('stops where the next move is the person’s, or there is none', () => {
    for (const [status, state] of [
      ['in_progress', 'draft'],
      ['more_needed', 'needs_info'],
      ['approved', 'approved'],
      ['declined_can_retry', 'rejected'],
      ['declined_final', 'rejected'],
      ['expired', 'expired'],
    ] as const) {
      expect(interval(viewOf(status, state, ago(SECOND)))).toBe(false)
    }
  })

  it('stops on an answer that asking again would not change, and not on a server error', () => {
    const view = viewOf('being_checked', 'checking', ago(SECOND))
    expect(interval(view, new ApiError(401, null))).toBe(false)
    expect(interval(view, new ApiError(404, null))).toBe(false)
    expect(interval(view, new ApiError(503, null))).toBe(POLL_FAST_MS)
    expect(interval(view, new TypeError('Failed to fetch'))).toBe(POLL_FAST_MS)
  })
})
