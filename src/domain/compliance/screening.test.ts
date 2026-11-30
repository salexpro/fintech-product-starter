import { describe, expect, it } from 'vitest'

import { ASSET_CODES } from '../money/assets'
import { isEventType } from '../outbox/events'
import {
  assertScreeningDecision,
  assertScreeningRequest,
  COUNTERPARTY_KINDS,
  SCREENING_DIRECTIONS,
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
  it('names one event per subject, whatever the decision', () => {
    expect(screeningEventType('transfer')).toBe('transfer.screening.decided')
  })

  it('gives a type the outbox accepts, for every subject', () => {
    for (const subject of SCREENING_SUBJECTS) {
      expect(isEventType(screeningEventType(subject))).toBe(true)
    }
  })
})

describe('screeningEvent', () => {
  it('builds the event on the aggregate of the subject, keyed by the hold, with the decision in its payload', () => {
    expect(
      screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution: 'released',
      })
    ).toEqual({
      aggregateType: 'transfer',
      aggregateId: 'tr_1',
      type: 'transfer.screening.decided',
      key: 'hold:hold_9',
      payload: { holdId: 'hold_9', resolution: 'released' },
    })
  })

  it('gives one hold one event, whichever way it is decided', () => {
    expect(screeningEventKey('hold_9')).toBe('hold:hold_9')
    const event = (resolution: 'released' | 'rejected') =>
      screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution,
      })
    // The same aggregate, type and key: the outbox stores the first
    const { payload: released, ...rest } = event('released')
    const { payload: rejected, ...same } = event('rejected')
    expect(rest).toEqual(same)
    expect(released).not.toEqual(rejected)
  })

  it.each<[string, Parameters<typeof screeningEvent>[0]]>([
    [
      'a hold without an id',
      {
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: '',
        resolution: 'rejected',
      },
    ],
    [
      'a decision it does not know',
      {
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution: 'maybe' as 'rejected',
      },
    ],
  ])('refuses %s', (_, input) => {
    expect(() => screeningEvent(input)).toThrow(ScreeningError)
  })
})

describe('screeningEventPayload', () => {
  it('reads the id of the hold and the decision', () => {
    expect(
      screeningEventPayload({
        holdId: 'hold_9',
        resolution: 'rejected',
        extra: true,
      })
    ).toEqual({ holdId: 'hold_9', resolution: 'rejected' })
  })

  it('reads what screeningEvent wrote', () => {
    for (const resolution of SCREENING_RESOLUTIONS) {
      const event = screeningEvent({
        subject: { type: 'transfer', id: 'tr_1' },
        holdId: 'hold_9',
        resolution,
      })
      expect(screeningEventPayload(event.payload ?? {})).toEqual({
        holdId: 'hold_9',
        resolution,
      })
    }
  })

  it.each([
    {},
    { holdId: '' },
    { holdId: 9 },
    { hold: 'hold_9' },
    { holdId: 'hold_9' },
    { holdId: 'hold_9', resolution: 'maybe' },
    { holdId: 'hold_9', resolution: 1 },
    { resolution: 'released' },
  ])('refuses %j', (payload) => {
    expect(() => screeningEventPayload(payload)).toThrow(ScreeningError)
  })
})

describe('assertScreeningRequest', () => {
  it('passes a request a check can answer', () => {
    expect(() => assertScreeningRequest(request)).not.toThrow()
    expect(() =>
      assertScreeningRequest({ ...request, counterparty: null })
    ).not.toThrow()
    for (const direction of SCREENING_DIRECTIONS) {
      for (const asset of ASSET_CODES) {
        for (const kind of COUNTERPARTY_KINDS) {
          expect(() =>
            assertScreeningRequest({
              ...request,
              direction,
              asset,
              counterparty: { kind, reference: 'ref_1' },
            })
          ).not.toThrow()
        }
      }
    }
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
    ['a direction it does not know', { direction: 'sideways' as 'in' }],
    ['an asset it does not know', { asset: 'XYZ' as 'USD' }],
    ['an amount that is a number', { amount: 12050 as unknown as bigint }],
    ['an amount that is a string', { amount: '12050' as unknown as bigint }],
    [
      'a counterparty of a kind it does not know',
      { counterparty: { kind: 'iban' as 'bank_account', reference: 'x' } },
    ],
    [
      'a counterparty left out instead of null',
      { counterparty: undefined as unknown as null },
    ],
    [
      'a counterparty whose reference is not text',
      {
        counterparty: {
          kind: 'bank_account',
          reference: 42 as unknown as string,
        },
      },
    ],
    [
      'a subject id that is not text',
      { subject: { type: 'transfer', id: 7 as unknown as string } },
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
