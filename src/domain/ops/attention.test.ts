import { describe, expect, it } from 'vitest'

import { wellReading } from '~test/support/platform-reading'

import { WAITING_QUEUES } from '../alerts/checks'
import { problemsIn } from '../alerts/rules'
import { ALERT_TIMINGS } from '../alerts/timings'
import {
  inOrderOfAttention,
  isCountedOnHome,
  urgencyOfQueue,
  type Urgency,
} from './attention'

const HOUR = 60 * 60 * 1000
const NOW = new Date('2026-12-24T09:00:00.000Z')
const ago = (hours: number) => new Date(+NOW - hours * HOUR)

describe('urgencyOfQueue', () => {
  it('is urgent once the oldest has waited for longer than an alert allows', () => {
    // An hour for a parked transfer, a day for a decision
    expect(urgencyOfQueue('transfers', ago(0.9), NOW)).toBe('waiting')
    expect(urgencyOfQueue('transfers', ago(1.1), NOW)).toBe('urgent')
    expect(urgencyOfQueue('holds', ago(23), NOW)).toBe('waiting')
    expect(urgencyOfQueue('holds', ago(25), NOW)).toBe('urgent')
  })

  it('is urgent at once for what background work gave up on', () => {
    expect(urgencyOfQueue('orders', null, NOW)).toBe('urgent')
    expect(urgencyOfQueue('conversions', ago(0), NOW)).toBe('urgent')
  })

  it.each(WAITING_QUEUES)(
    'is so for %s exactly when the alert about them is told',
    (queue) => {
      const limitMs = ALERT_TIMINGS.waitingMs[queue]
      const ages = [0, 1, limitMs - 1, limitMs, limitMs + 1, 3 * 24 * HOUR]
      const times = ages
        .filter((ms) => ms >= 0)
        .map((ms) => new Date(+NOW - ms))
      for (const oldestAt of [null, ...times]) {
        const well = wellReading(NOW)
        const waiting = { ...well.waiting, [queue]: { count: 1, oldestAt } }
        const isTold = problemsIn(
          { ...well, waiting },
          [],
          ALERT_TIMINGS,
          NOW
        ).some(({ subject }) => subject === queue)
        expect(
          urgencyOfQueue(queue, oldestAt, NOW) === 'urgent',
          `the oldest since ${oldestAt?.toISOString() ?? 'nobody knows when'}`
        ).toBe(isTold)
      }
    }
  )
})

describe('isCountedOnHome', () => {
  it('is so for what the home counts, and not for the rest of the platform', () => {
    expect(isCountedOnHome({ check: 'money_waiting', subject: 'holds' })).toBe(
      true
    )
    expect(isCountedOnHome({ check: 'work_failed', subject: 'events' })).toBe(
      true
    )
    expect(
      isCountedOnHome({ check: 'ledger_off', subject: 'stores_differ' })
    ).toBe(true)
    expect(
      isCountedOnHome({ check: 'ledger_off', subject: 'does_not_add_up' })
    ).toBe(false)
    expect(
      isCountedOnHome({ check: 'flow_quiet', subject: 'bank_deposits' })
    ).toBe(false)
  })
})

describe('inOrderOfAttention', () => {
  const item = (id: string, urgency: Urgency, since: Date | null) => ({
    id,
    urgency,
    since,
  })
  const ids = (items: { id: string }[]) => items.map(({ id }) => id)

  it('has the most urgent first, and the oldest of each first', () => {
    const items = [
      item('young hold', 'waiting', ago(1)),
      item('old hold', 'waiting', ago(20)),
      item('parked', 'urgent', ago(3)),
      item('stuck', 'urgent', ago(50)),
      item('stopped', 'now', ago(0.5)),
    ]
    expect(ids(inOrderOfAttention(items))).toEqual([
      'stopped',
      'stuck',
      'parked',
      'old hold',
      'young hold',
    ])
    // What it was given is left as it was
    expect(items[0].id).toBe('young hold')
  })

  it('puts one with no time first in its group, and keeps the order of equals', () => {
    expect(
      ids(
        inOrderOfAttention([
          item('a', 'urgent', ago(5)),
          item('b', 'urgent', null),
          item('c', 'waiting', ago(2)),
          item('d', 'waiting', ago(2)),
        ])
      )
    ).toEqual(['b', 'a', 'c', 'd'])
  })
})
