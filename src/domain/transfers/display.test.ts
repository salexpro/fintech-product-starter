import { describe, expect, it } from 'vitest'

import {
  CUSTOMER_TRANSFER_STATES,
  displayCopyFor,
  displayStateOf,
  IN_REVIEW_COPY,
  isFinalDisplayState,
  TRANSFER_DISPLAY_LABELS,
  TRANSFER_DISPLAY_STATES,
} from './display'
import { TRANSFER_REASONS } from './reasons'
import { STATES_BY_KIND } from './states'
import { TRANSFER_KINDS, TRANSFER_RAILS } from './transfer'

describe('the state a customer is shown', () => {
  it('is one of the short list for every state of every kind', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const state of STATES_BY_KIND[kind]) {
        expect(TRANSFER_DISPLAY_STATES).toContain(
          displayStateOf({ kind, state, failureReason: null })
        )
      }
    }
  })

  it('is processing for every step under way, the retry lane and a parked transfer', () => {
    for (const state of [
      'created',
      'submitted',
      'pending',
      'parked',
    ] as const) {
      expect(
        displayStateOf({ kind: 'deposit', state, failureReason: null })
      ).toBe('processing')
    }
    for (const state of [
      'created',
      'submitting',
      'submitted',
      'parked',
    ] as const) {
      expect(
        displayStateOf({
          kind: 'withdrawal',
          state,
          failureReason: TRANSFER_REASONS.provider_retries_exhausted,
        })
      ).toBe('processing')
    }
  })

  it('is in review for a held withdrawal, whatever the hold says', () => {
    expect(
      displayStateOf({
        kind: 'withdrawal',
        state: 'held',
        failureReason: null,
      })
    ).toBe('in_review')
  })

  it('is in review for a settled deposit the bank took back after it was spent', () => {
    expect(
      displayStateOf({
        kind: 'deposit',
        state: 'parked',
        failureReason: TRANSFER_REASONS.late_return_uncovered,
      })
    ).toBe('in_review')
  })

  it('shows a refusal after a review as a plain failure', () => {
    expect(
      displayStateOf({
        kind: 'withdrawal',
        state: 'rejected',
        failureReason: TRANSFER_REASONS.screening_rejected,
      })
    ).toBe('failed')
  })

  it('is final only once the customer has their answer', () => {
    expect(CUSTOMER_TRANSFER_STATES.filter(isFinalDisplayState)).toEqual([
      'completed',
      'returned',
      'failed',
    ])
  })

  it('has a label for every state', () => {
    for (const state of CUSTOMER_TRANSFER_STATES) {
      expect(TRANSFER_DISPLAY_LABELS[state]).toMatch(/^[A-Z][a-z ]+$/)
    }
  })
})

describe('the words under the state', () => {
  it('are the same for every withdrawal in review, and give no reason', () => {
    for (const rail of TRANSFER_RAILS) {
      expect(
        displayCopyFor({ kind: 'withdrawal', rail, state: 'in_review' })
      ).toBe(IN_REVIEW_COPY)
    }
    expect(IN_REVIEW_COPY).not.toMatch(
      /screen|sanction|risk|suspic|complian|rule|limit|because/i
    )
  })

  it('say of a deposit in review that the bank took it back, and promise no message', () => {
    const words = displayCopyFor({
      kind: 'deposit',
      rail: 'bank',
      state: 'in_review',
    })
    expect(words).toMatch(
      /^Your bank took this deposit back, and the money was/
    )
    expect(words).toMatch(/Our team will settle it\./)
    expect(words).not.toMatch(/you spent|available balance|contact|message/i)
  })

  it('exist for every state that is not a failure', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const rail of TRANSFER_RAILS) {
        for (const state of ['processing', 'in_review', 'completed'] as const) {
          expect(displayCopyFor({ kind, rail, state }).length).toBeGreaterThan(
            10
          )
        }
      }
    }
  })

  it('say of a stopped payment that it was not sent, and of no other', () => {
    for (const rail of TRANSFER_RAILS) {
      const words = (state: 'stopped' | 'processing') =>
        displayCopyFor({ kind: 'withdrawal', rail, state })
      expect(words('stopped')).toBe(
        'This payment is stopped and has not been sent.'
      )
      // Also shown while nobody knows whether it was
      expect(words('processing')).not.toMatch(/sen[dt]/)
    }
  })

  it('never claim a deposit is spendable while it is processing', () => {
    expect(
      displayCopyFor({ kind: 'deposit', rail: 'bank', state: 'processing' })
    ).toMatch(/once it has arrived/)
  })
})
