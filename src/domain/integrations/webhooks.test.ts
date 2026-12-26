import { describe, expect, it } from 'vitest'

import { TRANSFER_STATES } from '../transfers/states'
import {
  announcementEvent,
  MAX_WEBHOOK_TRIES,
  transferEventTypeOf,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_RETRY_WAITS_MS,
  webhookBody,
  webhookRetryDelayMs,
} from './webhooks'

describe('transferEventTypeOf', () => {
  it.each([
    ['deposit', 'settled', 'transfer.settled'],
    ['deposit', 'returned', 'transfer.returned'],
    ['deposit', 'failed', 'transfer.failed'],
    ['withdrawal', 'settled', 'transfer.settled'],
    ['withdrawal', 'returned', 'transfer.returned'],
    ['withdrawal', 'failed', 'transfer.failed'],
  ] as const)('a %s in %s is %s', (kind, state, type) => {
    expect(transferEventTypeOf({ kind, state, failureReason: null })).toBe(type)
  })

  it('tells a rejected withdrawal as any other failure', () => {
    expect(
      transferEventTypeOf({
        kind: 'withdrawal',
        state: 'rejected',
        failureReason: null,
      })
    ).toBe('transfer.failed')
  })

  it('says nothing of a hold, a park or any other step on the way', () => {
    const quiet = TRANSFER_STATES.filter(
      (state) =>
        transferEventTypeOf({
          kind: 'withdrawal',
          state,
          failureReason: null,
        }) === null
    )
    expect(quiet).toEqual(
      expect.arrayContaining(['created', 'held', 'submitting', 'parked'])
    )
    expect(
      transferEventTypeOf({
        kind: 'deposit',
        state: 'parked',
        failureReason: 'LATE_RETURN_UNCOVERED',
      })
    ).toBeNull()
  })
})

describe('the retry schedule', () => {
  it('waits longer after each failed try', () => {
    const waits = [...WEBHOOK_RETRY_WAITS_MS]
    expect(waits).toEqual([...waits].sort((a, b) => a - b))
    expect(new Set(waits).size).toBe(waits.length)
    expect(MAX_WEBHOOK_TRIES).toBe(waits.length + 1)
  })

  it('adds up to a tenth on top, so failures do not come back together', () => {
    expect(webhookRetryDelayMs(1, 0)).toBe(60_000)
    expect(webhookRetryDelayMs(1, 1)).toBe(66_000)
    expect(webhookRetryDelayMs(2, 0)).toBe(5 * 60_000)
  })

  it('has no wait after the last try', () => {
    expect(webhookRetryDelayMs(MAX_WEBHOOK_TRIES, 0)).toBeNull()
    expect(webhookRetryDelayMs(MAX_WEBHOOK_TRIES + 1, 0)).toBeNull()
  })
})

describe('webhookBody', () => {
  it('is thin: ids, type, state, amount, currency and time', () => {
    const body = webhookBody({
      id: '3f0c2f6e-5b1d-5a43-9f0e-7f3a1c2b4d5e',
      type: 'transfer.settled',
      transferId: 't1',
      customerId: 'c1',
      state: 'completed',
      amount: '150.00',
      currency: 'USD',
      occurredAt: new Date('2026-03-01T12:00:00.000Z'),
    })
    expect(body).toEqual({
      id: '3f0c2f6e-5b1d-5a43-9f0e-7f3a1c2b4d5e',
      type: 'transfer.settled',
      timestamp: '2026-03-01T12:00:00.000Z',
      data: {
        transferId: 't1',
        customerId: 'c1',
        state: 'completed',
        amount: '150.00',
        currency: 'USD',
      },
    })
    expect(WEBHOOK_EVENT_TYPES).toHaveLength(3)
  })
})

describe('announcementEvent', () => {
  it('carries when the transfer ended, and is keyed by the transfer and type only', () => {
    const at = new Date('2026-03-02T10:00:00.000Z')
    expect(announcementEvent('t-1', 'transfer.failed', at)).toEqual({
      aggregateType: 'announcement',
      aggregateId: 't-1',
      type: 'integrations.announce',
      key: 'transfer.failed',
      payload: {
        type: 'transfer.failed',
        occurredAt: '2026-03-02T10:00:00.000Z',
      },
    })
  })
})
