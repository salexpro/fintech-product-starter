import { describe, expect, it } from 'vitest'

import { isTimelineTone } from '../shared/timeline'
import { APPLICATION_STATES, type ApplicationState } from './application'
import {
  describeApplicationMove,
  isOnboardingStatus,
  ONBOARDING_ACTIONS,
  ONBOARDING_STATUS_COPY,
  ONBOARDING_STATUSES,
  onboardingMovesByItself,
  onboardingStatusOf,
  upcomingApplicationSteps,
  type OnboardingStatus,
} from './status'

const verified = { verifiedAt: new Date('2026-03-01T10:00:00Z') }
const unverified = { verifiedAt: null }

describe('the statuses a person is shown', () => {
  it('are nine', () => {
    expect(ONBOARDING_STATUSES).toEqual([
      'not_started',
      'in_progress',
      'being_checked',
      'more_needed',
      'with_reviewer',
      'approved',
      'declined_can_retry',
      'declined_final',
      'expired',
    ])
  })

  it('tell a status from any other value', () => {
    for (const status of ONBOARDING_STATUSES) {
      expect(isOnboardingStatus(status)).toBe(true)
    }
    for (const value of ['draft', 'APPROVED', '', null, undefined, 1]) {
      expect(isOnboardingStatus(value)).toBe(false)
    }
  })
})

describe('onboardingStatusOf', () => {
  // The whole matrix for a customer who is not verified: every state
  // of the latest application, with and without another try.
  const expected: Record<
    ApplicationState,
    { retry: OnboardingStatus; final: OnboardingStatus }
  > = {
    draft: { retry: 'in_progress', final: 'in_progress' },
    submitted: { retry: 'being_checked', final: 'being_checked' },
    hosted_check: { retry: 'in_progress', final: 'in_progress' },
    checking: { retry: 'being_checked', final: 'being_checked' },
    needs_info: { retry: 'more_needed', final: 'more_needed' },
    in_review: { retry: 'with_reviewer', final: 'with_reviewer' },
    approved: { retry: 'approved', final: 'approved' },
    rejected: { retry: 'declined_can_retry', final: 'declined_final' },
    expired: { retry: 'expired', final: 'expired' },
  }

  it('covers every state of an application', () => {
    expect(Object.keys(expected).sort()).toEqual([...APPLICATION_STATES].sort())
  })

  it.each(
    APPLICATION_STATES.flatMap((state) => [
      [state, true, expected[state].retry] as const,
      [state, false, expected[state].final] as const,
    ])
  )(
    'not verified, latest application %s, retry allowed %s: %s',
    (state, retryAllowed, status) => {
      expect(
        onboardingStatusOf({
          customer: unverified,
          application: { state, retryAllowed },
        })
      ).toBe(status)
    }
  )

  it('is not started for a customer with no application', () => {
    expect(
      onboardingStatusOf({ customer: unverified, application: null })
    ).toBe('not_started')
  })

  it('is approved for a verified customer with no application, as the seeded one is', () => {
    expect(onboardingStatusOf({ customer: verified, application: null })).toBe(
      'approved'
    )
  })

  it.each(
    APPLICATION_STATES.flatMap((state) => [
      [state, true] as const,
      [state, false] as const,
    ])
  )(
    'is approved for a verified customer, whatever is on file (%s, retry allowed %s)',
    (state, retryAllowed) => {
      expect(
        onboardingStatusOf({
          customer: verified,
          application: { state, retryAllowed },
        })
      ).toBe('approved')
    }
  )

  it('reaches every one of the nine', () => {
    const reached = new Set<OnboardingStatus>([
      onboardingStatusOf({ customer: unverified, application: null }),
      ...APPLICATION_STATES.flatMap((state) =>
        [true, false].map((retryAllowed) =>
          onboardingStatusOf({
            customer: unverified,
            application: { state, retryAllowed },
          })
        )
      ),
    ])
    expect([...reached].sort()).toEqual([...ONBOARDING_STATUSES].sort())
  })
})

describe('the copy for each status', () => {
  it('has an entry for every status and for nothing else', () => {
    expect(Object.keys(ONBOARDING_STATUS_COPY).sort()).toEqual(
      [...ONBOARDING_STATUSES].sort()
    )
  })

  it.each(ONBOARDING_STATUSES)(
    '%s has a label, a title and a body in whole sentences',
    (status) => {
      const copy = ONBOARDING_STATUS_COPY[status]
      expect(copy.label.length).toBeGreaterThan(0)
      expect(copy.label.length).toBeLessThanOrEqual(20)
      expect(copy.title.length).toBeGreaterThan(0)
      expect(copy.title).not.toMatch(/[.!]$/)
      expect(copy.body).toMatch(/\.$/)
      // Plain punctuation only
      for (const text of [copy.label, copy.title, copy.body]) {
        expect(text).not.toMatch(/[–—]/)
      }
    }
  )

  it('offers an action exactly where it is the person’s turn', () => {
    const withAction = ONBOARDING_STATUSES.filter(
      (status) => ONBOARDING_STATUS_COPY[status].action !== null
    )
    expect(withAction).toEqual([
      'not_started',
      'in_progress',
      'more_needed',
      'declined_can_retry',
      'expired',
    ])
  })

  it('names each action from the fixed list, with words on the button', () => {
    for (const status of ONBOARDING_STATUSES) {
      const { action } = ONBOARDING_STATUS_COPY[status]
      if (action === null) continue
      expect(ONBOARDING_ACTIONS).toContain(action.kind)
      expect(action.label.length).toBeGreaterThan(0)
    }
    expect(ONBOARDING_STATUS_COPY.not_started.action?.kind).toBe('start')
    expect(ONBOARDING_STATUS_COPY.in_progress.action?.kind).toBe('continue')
    expect(ONBOARDING_STATUS_COPY.more_needed.action?.kind).toBe('provide_info')
    expect(ONBOARDING_STATUS_COPY.declined_can_retry.action?.kind).toBe(
      'start_again'
    )
    expect(ONBOARDING_STATUS_COPY.expired.action?.kind).toBe('start_again')
  })

  it('promises a verified customer nothing that still needs a second factor', () => {
    // A withdrawal asks for a code, and a customer without an
    // authenticator app cannot give one
    const { body } = ONBOARDING_STATUS_COPY.approved
    expect(body).not.toMatch(/can now [^.]*withdraw/i)
    expect(body).toMatch(/Withdrawals also ask for a code/)
  })

  it('offers no way on after a decline that is final', () => {
    expect(ONBOARDING_STATUS_COPY.declined_final.action).toBeNull()
    expect(ONBOARDING_STATUS_COPY.declined_final.body).toMatch(/support/)
  })

  it('reads as good news only when approved, and as bad news only when declined', () => {
    const tones = Object.fromEntries(
      ONBOARDING_STATUSES.map((status) => [
        status,
        ONBOARDING_STATUS_COPY[status].tone,
      ])
    )
    expect(tones).toEqual({
      not_started: 'neutral',
      in_progress: 'info',
      being_checked: 'info',
      more_needed: 'attention',
      with_reviewer: 'info',
      approved: 'success',
      declined_can_retry: 'danger',
      declined_final: 'danger',
      expired: 'attention',
    })
  })
})

describe('onboardingMovesByItself', () => {
  it('is true while the provider, the background work or a reviewer has the next step', () => {
    expect(onboardingMovesByItself('being_checked', 'submitted')).toBe(true)
    expect(onboardingMovesByItself('being_checked', 'checking')).toBe(true)
    expect(onboardingMovesByItself('with_reviewer', 'in_review')).toBe(true)
  })

  it('is true while the check is open on another page, and not over a draft', () => {
    expect(onboardingMovesByItself('in_progress', 'hosted_check')).toBe(true)
    expect(onboardingMovesByItself('in_progress', 'draft')).toBe(false)
  })

  it('is false when the next move is the person’s, or there is none', () => {
    for (const status of [
      'not_started',
      'more_needed',
      'approved',
      'declined_can_retry',
      'declined_final',
      'expired',
    ] as const) {
      expect(onboardingMovesByItself(status, undefined)).toBe(false)
    }
    expect(onboardingMovesByItself(undefined, undefined)).toBe(false)
  })
})

const mayRetry = { retryAllowed: true }

describe('describeApplicationMove', () => {
  it.each(APPLICATION_STATES)('has words for a move to %s', (state) => {
    for (const latest of [true, false]) {
      const described = describeApplicationMove(state, latest, mayRetry)
      expect(described).not.toBeNull()
      expect(described!.title.length).toBeGreaterThan(0)
      expect(isTimelineTone(described!.tone)).toBe(true)
    }
  })

  it('reads a step that is over as done', () => {
    for (const state of [
      'draft',
      'submitted',
      'hosted_check',
      'checking',
      'needs_info',
      'in_review',
    ] as const) {
      expect(describeApplicationMove(state, false, mayRetry)).toEqual({
        state: expect.any(String),
        title: expect.any(String),
        tone: 'done',
      })
    }
  })

  it('reads the step the application is in by how it stands', () => {
    const tones = Object.fromEntries(
      APPLICATION_STATES.map((state) => [
        state,
        describeApplicationMove(state, true, mayRetry)!.tone,
      ])
    )
    expect(tones).toEqual({
      draft: 'current',
      submitted: 'current',
      hosted_check: 'attention',
      checking: 'current',
      needs_info: 'attention',
      in_review: 'attention',
      approved: 'done',
      rejected: 'failed',
      expired: 'failed',
    })
  })

  it('gives each move the status a person is shown, never the state kept', () => {
    const shown = Object.fromEntries(
      APPLICATION_STATES.map((state) => [
        state,
        describeApplicationMove(state, true, mayRetry)!.state,
      ])
    )
    expect(shown).toEqual({
      draft: 'in_progress',
      submitted: 'being_checked',
      hosted_check: 'in_progress',
      checking: 'being_checked',
      needs_info: 'more_needed',
      in_review: 'with_reviewer',
      approved: 'approved',
      rejected: 'declined_can_retry',
      expired: 'expired',
    })
    for (const status of Object.values(shown)) {
      expect(ONBOARDING_STATUSES).toContain(status)
    }
    expect(
      describeApplicationMove('rejected', true, { retryAllowed: false })!.state
    ).toBe('declined_final')
  })

  it('shows nothing for a state it does not know', () => {
    expect(describeApplicationMove('escalated', true, mayRetry)).toBeNull()
    expect(describeApplicationMove('', false, mayRetry)).toBeNull()
  })
})

describe('upcomingApplicationSteps', () => {
  it('lists every step for someone who has not started', () => {
    expect(upcomingApplicationSteps(null)).toHaveLength(4)
  })

  it('gets shorter as the application moves on, and ends with the decision', () => {
    const lengths = (
      ['draft', 'submitted', 'hosted_check', 'checking', 'in_review'] as const
    ).map((state) => {
      const steps = upcomingApplicationSteps(state)
      expect(steps.at(-1)).toBe('Decision')
      return steps.length
    })
    expect(lengths).toEqual([3, 2, 1, 1, 1])
  })

  it('puts sending again ahead of someone who was asked for more', () => {
    expect(upcomingApplicationSteps('needs_info')).toEqual(
      upcomingApplicationSteps('draft')
    )
  })

  it('has nothing ahead of an application that is over', () => {
    for (const state of ['approved', 'rejected', 'expired'] as const) {
      expect(upcomingApplicationSteps(state)).toEqual([])
    }
  })
})
