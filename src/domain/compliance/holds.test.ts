import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { InvalidTransitionError } from '../shared/state-machine'
import {
  HOLD_ACTION_RESOLUTIONS,
  HOLD_ACTIONS,
  HOLD_AGGREGATE,
  HOLD_ERROR_CODES,
  HOLD_NOTE_LABELS,
  HOLD_PAST_REJECT_NOTES,
  HOLD_REASONS,
  HOLD_REJECT_NOTE_LABELS,
  HOLD_REJECT_NOTES,
  HOLD_RELEASE_NOTE_LABELS,
  HOLD_RELEASE_NOTES,
  HOLD_STATES,
  holdMachine,
  isHoldNoteFor,
  isHoldReason,
  maskCounterpartyReference,
  PROVIDER_REVIEW_REASONS,
} from './holds'
import { SCREENING_RESOLUTIONS } from './screening'

describe('the hold machine', () => {
  it('starts open and ends released or rejected', () => {
    expect(holdMachine.states).toEqual(['open', 'released', 'rejected'])
    expect(holdMachine.initial).toBe('open')
    expect(holdMachine.terminal).toEqual(['released', 'rejected'])
    expect(holdMachine.name).toBe(HOLD_AGGREGATE)
  })

  // Every pair of states, spelled out. A new move has to be added here.
  const allowed = new Set(['open>released', 'open>rejected'])
  it.each(
    HOLD_STATES.flatMap((from) => HOLD_STATES.map((to) => [from, to] as const))
  )('%s to %s', (from, to) => {
    const expected = allowed.has(`${from}>${to}`)
    expect(holdMachine.canTransition(from, to)).toBe(expected)
    if (expected) {
      expect(() => holdMachine.assertTransition(from, to)).not.toThrow()
    } else {
      expect(() => holdMachine.assertTransition(from, to)).toThrow(
        InvalidTransitionError
      )
    }
  })

  it('never leaves a decided state', () => {
    expect(holdMachine.isTerminal('open')).toBe(false)
    for (const state of ['released', 'rejected'] as const) {
      expect(holdMachine.isTerminal(state)).toBe(true)
      expect(holdMachine.next(state)).toEqual([])
    }
  })

  it('tells a state from any other value', () => {
    expect(holdMachine.isState('open')).toBe(true)
    for (const value of ['held', 'OPEN', '', null, undefined, 1]) {
      expect(holdMachine.isState(value)).toBe(false)
    }
  })
})

describe('the actions', () => {
  it('are release and reject, and each ends in the state the flow is told', () => {
    expect(HOLD_ACTIONS).toEqual(['release', 'reject'])
    expect(HOLD_ACTION_RESOLUTIONS).toEqual({
      release: 'released',
      reject: 'rejected',
    })
    // What a person can do is what the seam can tell the flow
    expect(Object.values(HOLD_ACTION_RESOLUTIONS).sort()).toEqual(
      [...SCREENING_RESOLUTIONS].sort()
    )
    for (const action of HOLD_ACTIONS) {
      expect(
        holdMachine.canTransition('open', HOLD_ACTION_RESOLUTIONS[action])
      ).toBe(true)
    }
  })
})

describe('the reasons', () => {
  it('are reason codes, each once', () => {
    expect(new Set(HOLD_REASONS).size).toBe(HOLD_REASONS.length)
    for (const reason of HOLD_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
      expect(isHoldReason(reason)).toBe(true)
    }
    for (const value of ['screening_amount_limit', 'Too large', '', null, 7]) {
      expect(isHoldReason(value)).toBe(false)
    }
  })

  it('let a provider give only the reasons that are about a provider', () => {
    expect(PROVIDER_REVIEW_REASONS).toEqual([
      'SCREENING_COUNTERPARTY_WATCHED',
      'SCREENING_PROVIDER_REVIEW',
    ])
    for (const reason of PROVIDER_REVIEW_REASONS) {
      expect(HOLD_REASONS).toContain(reason)
    }
  })
})

describe('the notes of a decision', () => {
  it('are reason codes with a label each', () => {
    const lists = [
      [HOLD_RELEASE_NOTES, HOLD_RELEASE_NOTE_LABELS],
      [HOLD_REJECT_NOTES, HOLD_REJECT_NOTE_LABELS],
    ] as const
    for (const [notes, labels] of lists) {
      expect(new Set(notes).size).toBe(notes.length)
      expect(Object.keys(labels).sort()).toEqual([...notes].sort())
      for (const note of notes) {
        expect(isReasonCode(note), note).toBe(true)
        expect(HOLD_NOTE_LABELS[note].length).toBeGreaterThan(5)
      }
    }
  })

  it('leave a confirmed match out of a rejection, and still read one made before', () => {
    for (const note of HOLD_PAST_REJECT_NOTES) {
      expect(isHoldNoteFor('reject', note)).toBe(false)
      expect(isHoldNoteFor('release', note)).toBe(false)
    }
    expect(HOLD_NOTE_LABELS.CONFIRMED_MATCH).toBe(
      'The check was right: a confirmed match'
    )
  })

  it('are never in both lists, so a note says which decision it is for', () => {
    const both = [...HOLD_RELEASE_NOTES, ...HOLD_REJECT_NOTES]
    expect(new Set(both).size).toBe(both.length)
  })

  it('are taken by their own decision, and refuse free text', () => {
    for (const note of HOLD_RELEASE_NOTES) {
      expect(isHoldNoteFor('release', note)).toBe(true)
      expect(isHoldNoteFor('reject', note)).toBe(false)
    }
    for (const note of HOLD_REJECT_NOTES) {
      expect(isHoldNoteFor('reject', note)).toBe(true)
      expect(isHoldNoteFor('release', note)).toBe(false)
    }
    for (const value of ['Looks fine to me', 'other', '', null, undefined]) {
      expect(isHoldNoteFor('release', value)).toBe(false)
      expect(isHoldNoteFor('reject', value)).toBe(false)
    }
  })
})

describe('the error codes', () => {
  it('are stable', () => {
    expect(HOLD_ERROR_CODES).toEqual({
      decided: 'HOLD_DECIDED',
      own_customer: 'HOLD_OWN_CUSTOMER',
    })
  })
})

describe('maskCounterpartyReference', () => {
  it.each([
    ['a bank account', '9900000001', '****0001'],
    ['a longer account', '021000021-9900000002', '021000...0002'],
    [
      'an address, with the capitals of its checksum',
      '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed',
      '0x5aAe...eAed',
    ],
    ['padding around it', '  9900000001  ', '****0001'],
    ['five characters', '12345', '****2345'],
  ])('keeps the end of %s', (_, reference, masked) => {
    expect(maskCounterpartyReference(reference)).toBe(masked)
  })

  it.each(['1234', '12', ''])(
    'shows nothing of %j, which is too short to mask',
    (reference) => {
      expect(maskCounterpartyReference(reference)).toBe('****')
    }
  )

  it('never returns the whole reference', () => {
    for (const reference of [
      '9900000001',
      '0xbad0000000000000000000000000000000000002',
      'dest_1',
      'abcde',
    ]) {
      const masked = maskCounterpartyReference(reference)
      expect(masked).not.toBe(reference)
      expect(masked).not.toContain(reference)
    }
  })
})
