import { describe, expect, it } from 'vitest'

import { ONBOARDING_STATUSES } from '../onboarding/status'
import { BUSINESS_APPLICATION_STATES } from './application'
import {
  BUSINESS_STATUS_COPY,
  businessMovesByItself,
  businessStatusOf,
  describeBusinessMove,
  upcomingBusinessSteps,
} from './status'

const unverified = { verifiedAt: null }

describe('businessStatusOf', () => {
  it.each([
    ['draft', 'in_progress'],
    ['submitted', 'being_checked'],
    ['checking', 'being_checked'],
    ['in_review', 'with_reviewer'],
    ['needs_info', 'more_needed'],
    ['approved', 'approved'],
    ['rejected', 'declined_final'],
    ['expired', 'expired'],
  ] as const)('%s reads as %s', (state, status) => {
    expect(
      businessStatusOf({
        customer: unverified,
        application: { state, retryAllowed: false },
      })
    ).toBe(status)
  })

  it('tells a decline that allows another try from one that does not', () => {
    expect(
      businessStatusOf({
        customer: unverified,
        application: { state: 'rejected', retryAllowed: true },
      })
    ).toBe('declined_can_retry')
  })

  it('goes by the customer record first', () => {
    expect(businessStatusOf({ customer: unverified, application: null })).toBe(
      'not_started'
    )
    expect(
      businessStatusOf({
        customer: { verifiedAt: new Date(0) },
        application: null,
      })
    ).toBe('approved')
  })
})

describe('the words', () => {
  it('are there for every status and say business, not identity', () => {
    for (const status of ONBOARDING_STATUSES) {
      const { title, body } = BUSINESS_STATUS_COPY[status]
      expect(`${title} ${body}`).not.toMatch(/identity/i)
      expect(`${title} ${body}`).toMatch(/business|application/i)
    }
  })

  it('show each move with a public status and no state of the product', () => {
    for (const state of BUSINESS_APPLICATION_STATES) {
      for (const latest of [true, false]) {
        const words = describeBusinessMove(state, latest, {
          retryAllowed: false,
        })!
        expect(ONBOARDING_STATUSES).toContain(words.state)
        expect(JSON.stringify(words)).not.toMatch(/failed_|referred|flag/i)
      }
    }
    expect(
      describeBusinessMove('a_new_state', true, { retryAllowed: false })
    ).toBeNull()
  })

  it('count down the steps ahead', () => {
    expect(upcomingBusinessSteps(null)).toHaveLength(4)
    expect(upcomingBusinessSteps('needs_info')).toHaveLength(3)
    expect(upcomingBusinessSteps('checking')).toEqual(['A reviewer decides'])
    expect(upcomingBusinessSteps('in_review')).toEqual([])
  })

  it('wait by themselves only while someone else has the next step', () => {
    expect(ONBOARDING_STATUSES.filter(businessMovesByItself)).toEqual([
      'being_checked',
      'with_reviewer',
    ])
  })
})
