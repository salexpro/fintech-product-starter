import { describe, expect, it } from 'vitest'

import {
  CUSTOMER_TRANSFER_STATES,
  isFinalDisplayState,
  TRANSFER_DISPLAY_STATES,
} from './display'
import { TRANSFER_REASONS } from './reasons'
import { STATES_BY_KIND } from './states'
import { describeTransferMove, toneOfLatestStep } from './timeline'
import { TRANSFER_KINDS, type TransferKind } from './transfer'

const move = (
  kind: TransferKind,
  toState: string,
  reason: string | null = null
) => describeTransferMove({ kind, rail: 'bank', toState, reason })

describe('the words for each move', () => {
  it('cover the path a customer waits through', () => {
    for (const state of ['created', 'submitted', 'pending', 'settled']) {
      expect(move('deposit', state)).not.toBeNull()
    }
    for (const state of ['created', 'submitted', 'settled']) {
      expect(move('withdrawal', state)).not.toBeNull()
    }
  })

  it('leave out the hand-overs and the retry lane', () => {
    expect(move('withdrawal', 'submitting')).toBeNull()
    expect(
      move('withdrawal', 'parked', 'PROVIDER_RETRIES_EXHAUSTED')
    ).toBeNull()
    expect(move('deposit', 'parked', 'STATUS_CHECKS_EXHAUSTED')).toBeNull()
  })

  it('do not show a step again when a person resumes a parked transfer', () => {
    expect(move('deposit', 'submitted', TRANSFER_REASONS.resumed)).toBeNull()
    expect(move('withdrawal', 'submitted', TRANSFER_REASONS.resumed)).toBeNull()
  })

  it('say a held withdrawal is in review, and nothing about why', () => {
    expect(move('withdrawal', 'held', 'SCREENING_AMOUNT_LIMIT')).toEqual({
      state: 'in_review',
      title: 'In review',
      tone: 'done',
    })
  })

  it('tell a refusal after a review the same as any failure', () => {
    expect(move('withdrawal', 'rejected', 'SCREENING_REJECTED')).toEqual(
      move('withdrawal', 'failed', 'PROVIDER_REJECTED')
    )
  })

  it('say that the bank took a deposit back after it was spent, and that the team settled it', () => {
    expect(
      move('deposit', 'parked', TRANSFER_REASONS.late_return_uncovered)
    ).toMatchObject({
      title: 'In review',
      description: 'Your bank took the deposit back.',
    })
    expect(move('deposit', 'settled', TRANSFER_REASONS.resumed)).toEqual({
      state: 'completed',
      title: 'Settled by our team',
      tone: 'done',
    })
  })

  it('never say that money is still there which came in earlier', () => {
    expect(move('deposit', 'settled')?.description).toBe(
      'It was added to your available balance.'
    )
  })

  it('leave out a state they do not know', () => {
    for (const kind of TRANSFER_KINDS) {
      expect(move(kind, 'a_state_added_next_year')).toBeNull()
    }
  })

  it('never put a reason code into the words', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const state of STATES_BY_KIND[kind]) {
        const described = move(kind, state, 'SCREENING_RULE_17')
        if (!described) continue
        const words = `${described.title} ${described.description ?? ''}`
        expect(words).not.toMatch(/SCREENING|RULE|_/)
      }
    }
  })
})

describe('the state each move shows', () => {
  it('is a state the customer is shown, never one the product keeps', () => {
    const reasons = [null, ...Object.values(TRANSFER_REASONS)]
    for (const kind of TRANSFER_KINDS) {
      for (const state of STATES_BY_KIND[kind]) {
        for (const reason of reasons) {
          const described = move(kind, state, reason)
          if (!described) continue
          expect(TRANSFER_DISPLAY_STATES, `${kind} ${state}`).toContain(
            described.state
          )
        }
      }
    }
  })

  it('shows a refusal as failed, a hold as in review and a parked deposit as in review', () => {
    expect(move('withdrawal', 'rejected', 'SCREENING_REJECTED')?.state).toBe(
      'failed'
    )
    expect(move('withdrawal', 'held')?.state).toBe('in_review')
    expect(
      move('deposit', 'parked', TRANSFER_REASONS.late_return_uncovered)?.state
    ).toBe('in_review')
    expect(move('deposit', 'created')?.state).toBe('processing')
    expect(move('deposit', 'settled')?.state).toBe('completed')
  })
})

describe('the tone of the last step shown', () => {
  const done = {
    state: 'processing',
    title: 'Requested from your bank',
    tone: 'done',
  } as const

  it('is under way while the transfer is processing', () => {
    expect(toneOfLatestStep(done, 'processing').tone).toBe('current')
  })

  it('waits for someone while a person looks', () => {
    expect(toneOfLatestStep(done, 'in_review').tone).toBe('attention')
    expect(toneOfLatestStep(done, 'stopped').tone).toBe('attention')
  })

  it('stays as it is once the customer has their answer', () => {
    for (const shown of CUSTOMER_TRANSFER_STATES.filter(isFinalDisplayState)) {
      expect(toneOfLatestStep(done, shown).tone).toBe('done')
    }
    const failed = {
      state: 'failed',
      title: 'Deposit not completed',
      tone: 'failed',
    } as const
    expect(toneOfLatestStep(failed, 'processing').tone).toBe('failed')
  })
})
