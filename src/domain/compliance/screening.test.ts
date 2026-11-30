import { describe, expect, it } from 'vitest'

import { isEventType } from '../outbox/events'
import {
  assertScreeningDecision,
  assertScreeningRequest,
  SCREENING_RESOLUTIONS,
  SCREENING_SUBJECTS,
  screeningEvent,
  screeningEventKey,
  screeningEventPayload,
  screeningEventType,
  ScreeningError,
  type ScreeningDecision,
  type ScreeningRequest,
} from './screening'

const request: ScreeningRequest = {
  subject: { type: 'transfer', id: 'tr_1' },
  customerId: 'cust_1',
  direction: 'out',
  asset: 'USD',
  amount: 120_50n,
  counterparty: { kind: 'bank_account', reference: 'dest_1' },
}

describe('the lists', () => {
  it('screen transfers, and nothing else yet', () => {
    expect(SCREENING_SUBJECTS).toEqual(['transfer'])
  })

  it('let a person release a hold or reject it', () => {
    expect(SCREENING_RESOLUTIONS).toEqual(['released', 'rejected'])
  })
})

describe('screeningEventType', () => {
  it('names the event after the subject and the decision', () => {
    expect(screeningEventType('transfer', 'released')).toBe(
      'transfer.screening.released'
    )
    expect(screeningEventType('transfer', 'rejected')).toBe(
      'transfer.screening.rejected'
    )
  })

  it('gives a type the outbox accepts, for every subject and decision', () => {
    for (const subject of SCREENING_SUBJECTS) {
      for (const resolution of SCREENING_RESOLUTIONS) {
        expect(isEventType(screeningEventType(subject, resolution))).toBe(true)
      }
    }
  })
})

describe('screeningEvent', () => {
  it('builds the event on the aggregate of the subject, keyed by the hold', () => {
    expect(
      screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution: 'released',
      })
    ).toEqual({
      aggregateType: 'transfer',
      aggregateId: 'tr_1',
      type: 'transfer.screening.released',
      key: 'hold:hold_9',
      payload: { holdId: 'hold_9' },
    })
  })

  it('keys by the hold alone, so one hold has one event of each type', () => {
    expect(screeningEventKey('hold_9')).toBe('hold:hold_9')
    const event = (resolution: 'released' | 'rejected') =>
      screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution,
      })
    expect(event('released').key).toBe(event('rejected').key)
    expect(event('released').type).not.toBe(event('rejected').type)
  })

  it('refuses a hold without an id', () => {
    expect(() =>
      screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: '',
        resolution: 'rejected',
      })
    ).toThrow(ScreeningError)
  })
})

describe('screeningEventPayload', () => {
  it('reads the id of the hold', () => {
    expect(screeningEventPayload({ holdId: 'hold_9', extra: true })).toEqual({
      holdId: 'hold_9',
    })
  })

  it('reads what screeningEvent wrote', () => {
    const event = screeningEvent({
      subject: { type: 'transfer', id: 'tr_1' },
      holdId: 'hold_9',
      resolution: 'released',
    })
    expect(screeningEventPayload(event.payload ?? {})).toEqual({
      holdId: 'hold_9',
    })
  })

  it.each([{}, { holdId: '' }, { holdId: 9 }, { hold: 'hold_9' }])(
    'refuses %j',
    (payload) => {
      expect(() => screeningEventPayload(payload)).toThrow(ScreeningError)
    }
  )
})

describe('assertScreeningRequest', () => {
  it('passes a request a check can answer', () => {
    expect(() => assertScreeningRequest(request)).not.toThrow()
    expect(() =>
      assertScreeningRequest({ ...request, counterparty: null })
    ).not.toThrow()
  })

  it.each<[string, Partial<ScreeningRequest>]>([
    [
      'a subject that is not screened',
      { subject: { type: 'order' as 'transfer', id: 'o_1' } },
    ],
    ['a subject without an id', { subject: { type: 'transfer', id: '' } }],
    ['no customer', { customerId: '' }],
    ['an amount of zero', { amount: 0n }],
    ['a negative amount', { amount: -1n }],
    [
      'a counterparty without a reference',
      { counterparty: { kind: 'chain_address', reference: '' } },
    ],
  ])('refuses %s', (_, patch) => {
    expect(() => assertScreeningRequest({ ...request, ...patch })).toThrow(
      ScreeningError
    )
  })
})

describe('assertScreeningDecision', () => {
  it('passes a clear and a well-formed hold', () => {
    expect(() => assertScreeningDecision({ outcome: 'clear' })).not.toThrow()
    expect(() =>
      assertScreeningDecision({
        outcome: 'hold',
        holdId: 'hold_9',
        reason: 'SCREENING_AMOUNT_LIMIT',
      })
    ).not.toThrow()
  })

  it.each<[string, unknown]>([
    ['a hold without an id', { outcome: 'hold', holdId: '', reason: 'X' }],
    [
      'a hold whose reason is a sentence',
      { outcome: 'hold', holdId: 'hold_9', reason: 'Looks risky to me' },
    ],
    ['a hold without a reason', { outcome: 'hold', holdId: 'hold_9' }],
    ['an outcome it does not know', { outcome: 'maybe' }],
  ])('refuses %s', (_, decision) => {
    expect(() =>
      assertScreeningDecision(decision as ScreeningDecision)
    ).toThrow(ScreeningError)
  })
})
