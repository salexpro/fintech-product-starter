import { describe, expect, it } from 'vitest'

import { isEventType } from '../outbox/events'
import {
  statusDueAttempt,
  statusDueEvent,
  TRANSFER_EVENTS,
  transferClearedEvent,
  transferCreatedEvent,
} from './events'
import {
  describeFundingSource,
  findFundingSource,
  FUNDING_SOURCES,
} from './funding-sources'
import {
  MAX_STATUS_CHECKS,
  RETURN_WATCH_INTERVAL_SECONDS,
  RETURN_WATCH_SECONDS,
  statusCheckDelaySeconds,
} from './schedule'

describe('the wait between status checks', () => {
  it('starts short for the person who is watching', () => {
    expect(statusCheckDelaySeconds(0)).toBe(5)
    expect(statusCheckDelaySeconds(5)).toBe(5)
  })

  it('grows and never shrinks, up to a minute', () => {
    let before = 0
    for (let checks = 0; checks <= MAX_STATUS_CHECKS; checks += 1) {
      const wait = statusCheckDelaySeconds(checks)
      expect(wait).toBeGreaterThanOrEqual(before)
      expect(wait).toBeLessThanOrEqual(60)
      before = wait
    }
    expect(statusCheckDelaySeconds(MAX_STATUS_CHECKS)).toBe(60)
  })

  it('refuses a count that is not a whole number', () => {
    expect(() => statusCheckDelaySeconds(-1)).toThrow(RangeError)
    expect(() => statusCheckDelaySeconds(1.5)).toThrow(RangeError)
  })

  it('watches a settled transfer more than once before it stops', () => {
    expect(
      RETURN_WATCH_SECONDS / RETURN_WATCH_INTERVAL_SECONDS
    ).toBeGreaterThan(1)
  })
})

describe('the events of a transfer', () => {
  it('have types the outbox accepts', () => {
    for (const type of Object.values(TRANSFER_EVENTS)) {
      expect(isEventType(type)).toBe(true)
    }
  })

  it('are stored once each for created and cleared, and once per check', () => {
    expect(transferCreatedEvent('t1')).toMatchObject({
      aggregateType: 'transfer',
      aggregateId: 't1',
      key: 'created',
    })
    expect(transferClearedEvent('t1').key).toBe('cleared')
    expect(statusDueEvent('t1', 3)).toMatchObject({
      key: 'check:3',
      payload: { attempt: 3 },
    })
  })

  it('read the number of a check back, and refuse anything else', () => {
    expect(statusDueAttempt({ attempt: 7 })).toBe(7)
    for (const attempt of [0, -1, 1.5, '3', null, undefined]) {
      expect(() => statusDueAttempt({ attempt })).toThrow(RangeError)
    }
  })
})

describe('the linked accounts of the demo', () => {
  it('have ids of their own and show only the last four digits', () => {
    expect(new Set(FUNDING_SOURCES.map((source) => source.id)).size).toBe(
      FUNDING_SOURCES.length
    )
    for (const source of FUNDING_SOURCES) {
      expect(source.accountEnding).toMatch(/^\d{4}$/)
      expect(findFundingSource(source.id)).toBe(source)
      expect(describeFundingSource(source)).toContain(source.accountEnding)
    }
  })

  it('find nothing for an id that is not on the list', () => {
    expect(findFundingSource('fs_typed_by_hand')).toBeNull()
    expect(findFundingSource('')).toBeNull()
  })
})
