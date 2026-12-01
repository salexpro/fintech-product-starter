import { describe, expect, it } from 'vitest'

import {
  FAILURE_ACTION_LABELS,
  FAILURE_ACTIONS,
  failureCodeOf,
  failureCopyFor,
  TRANSFER_FAILURE_CODES,
} from './failure'
import { TRANSFER_REASONS } from './reasons'
import { STATES_BY_KIND } from './states'
import { TRANSFER_KINDS, TRANSFER_RAILS } from './transfer'

// Words that would tell a customer a transfer was screened or reviewed
const REVEALING =
  /screen|sanction|risk|suspic|complian|review|rule|watch ?list|flag/i

describe('the failure code a customer is sent', () => {
  it('is null for a transfer that has not failed or come back', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const state of STATES_BY_KIND[kind]) {
        if (['failed', 'rejected', 'returned'].includes(state)) continue
        expect(
          failureCodeOf({ kind, state, failureReason: 'PROVIDER_REJECTED' })
        ).toBeNull()
      }
    }
  })

  it('is RETURNED for a transfer the bank sent back', () => {
    for (const kind of TRANSFER_KINDS) {
      expect(
        failureCodeOf({
          kind,
          state: 'returned',
          failureReason: TRANSFER_REASONS.returned_by_bank,
        })
      ).toBe('RETURNED')
    }
  })

  it('is RETURNED_LATE for a deposit the bank took back after it arrived', () => {
    expect(
      failureCodeOf({
        kind: 'deposit',
        state: 'returned',
        failureReason: TRANSFER_REASONS.returned_by_bank,
        settledAt: new Date('2026-03-01T10:00:00.000Z'),
      })
    ).toBe('RETURNED_LATE')
    expect(
      failureCodeOf({
        kind: 'deposit',
        state: 'returned',
        failureReason: TRANSFER_REASONS.returned_by_bank,
        settledAt: null,
      })
    ).toBe('RETURNED')
    // A withdrawal that comes back gives the money back either way
    expect(
      failureCodeOf({
        kind: 'withdrawal',
        state: 'returned',
        failureReason: TRANSFER_REASONS.returned_by_bank,
        settledAt: new Date('2026-03-01T10:00:00.000Z'),
      })
    ).toBe('RETURNED')
  })

  it('is ADDRESS_REMOVED for a send the customer stopped by removing its address', () => {
    expect(
      failureCodeOf({
        kind: 'withdrawal',
        state: 'failed',
        failureReason: TRANSFER_REASONS.destination_removed,
      })
    ).toBe('ADDRESS_REMOVED')
    expect(
      failureCopyFor({
        kind: 'withdrawal',
        rail: 'chain',
        code: 'ADDRESS_REMOVED',
      })
    ).toMatchObject({
      title: 'You removed the address of this send',
      message:
        'The money is in your available balance again. You removed the address this was going to before it went out, so nothing was sent.',
      action: 'try_again',
    })
  })

  it('is DECLINED when the provider said no', () => {
    expect(
      failureCodeOf({
        kind: 'deposit',
        state: 'failed',
        failureReason: 'PROVIDER_REJECTED',
      })
    ).toBe('DECLINED')
  })

  it('is NOT_COMPLETED after a review, the same as for a reason nobody can explain', () => {
    const rejected = failureCodeOf({
      kind: 'withdrawal',
      state: 'rejected',
      failureReason: TRANSFER_REASONS.screening_rejected,
    })
    const unknown = failureCodeOf({
      kind: 'withdrawal',
      state: 'failed',
      failureReason: 'A_REASON_ADDED_NEXT_YEAR',
    })
    expect(rejected).toBe('NOT_COMPLETED')
    expect(unknown).toBe('NOT_COMPLETED')
  })

  it('never passes a stored reason through', () => {
    for (const reason of [
      ...Object.values(TRANSFER_REASONS),
      'PROVIDER_UNAVAILABLE',
      'toString',
      '__proto__',
    ]) {
      const code = failureCodeOf({
        kind: 'withdrawal',
        state: 'failed',
        failureReason: reason,
      })
      expect(TRANSFER_FAILURE_CODES).toContain(code)
    }
  })
})

describe('the copy map', () => {
  it('has words for every kind, rail and code', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const rail of TRANSFER_RAILS) {
        for (const code of TRANSFER_FAILURE_CODES) {
          const copy = failureCopyFor({ kind, rail, code })
          expect(copy.title.length).toBeGreaterThan(5)
          expect(copy.message.length).toBeGreaterThan(10)
          expect(FAILURE_ACTIONS).toContain(copy.action)
        }
      }
    }
  })

  it('says first what happened to the money', () => {
    for (const rail of TRANSFER_RAILS) {
      for (const code of TRANSFER_FAILURE_CODES) {
        expect(failureCopyFor({ kind: 'deposit', rail, code }).message).toMatch(
          code === 'RETURNED_LATE'
            ? /^The amount was taken back out of your balance\./
            : /^Nothing was added to your balance\./
        )
        expect(
          failureCopyFor({ kind: 'withdrawal', rail, code }).message
        ).toMatch(/^The money is in your available balance again\./)
      }
    }
  })

  it('gives nothing away about a review', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const rail of TRANSFER_RAILS) {
        for (const code of TRANSFER_FAILURE_CODES) {
          const { title, message } = failureCopyFor({ kind, rail, code })
          expect(`${title} ${message}`).not.toMatch(REVEALING)
        }
      }
    }
  })

  it('has a label for every action and kind', () => {
    for (const action of FAILURE_ACTIONS) {
      for (const kind of TRANSFER_KINDS) {
        expect(FAILURE_ACTION_LABELS[action][kind]).toMatch(/^[A-Z]/)
      }
    }
  })

  it('writes plain sentences, without dashes', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const code of TRANSFER_FAILURE_CODES) {
        const { title, message } = failureCopyFor({ kind, rail: 'bank', code })
        expect(`${title} ${message}`).not.toMatch(/[–—]/)
      }
    }
  })
})
