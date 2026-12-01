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
  BANK_RETURN_WINDOW_HOURS,
  DEMO_BANK_RETURN_WINDOW_HOURS,
  MAX_STATUS_CHECKS,
  nextReturnCheckAt,
  returnCheckDelaySeconds,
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
})

describe('the watch for a return after a bank transfer settled', () => {
  const settledAt = new Date('2026-03-01T10:00:00.000Z')
  const at = (seconds: number) => new Date(settledAt.getTime() + seconds * 1000)
  const DAY = 86_400

  it('is 60 days for a real bank, and short for the demo', () => {
    expect(BANK_RETURN_WINDOW_HOURS).toBe(60 * 24)
    expect(DEMO_BANK_RETURN_WINDOW_HOURS).toBeLessThan(24)
    expect(DEMO_BANK_RETURN_WINDOW_HOURS).toBeGreaterThan(0)
  })

  it('asks every 30 seconds for five minutes, then hourly for a day, then daily', () => {
    expect(returnCheckDelaySeconds(0)).toBe(30)
    expect(returnCheckDelaySeconds(299)).toBe(30)
    expect(returnCheckDelaySeconds(300)).toBe(3600)
    expect(returnCheckDelaySeconds(DAY - 1)).toBe(3600)
    expect(returnCheckDelaySeconds(DAY)).toBe(DAY)
    expect(returnCheckDelaySeconds(59 * DAY)).toBe(DAY)
  })

  it('refuses a time before the settlement', () => {
    expect(() => returnCheckDelaySeconds(-1)).toThrow(RangeError)
  })

  it('never asks later than the end of the window, and asks right at its end', () => {
    const windowSeconds = 3600
    expect(nextReturnCheckAt({ settledAt, now: at(0), windowSeconds })).toEqual(
      at(30)
    )
    // An hourly wait would pass the end: the check comes at the end
    expect(
      nextReturnCheckAt({ settledAt, now: at(600), windowSeconds })
    ).toEqual(at(3600))
  })

  it('stops once the window has closed', () => {
    for (const now of [at(3600), at(3601), at(90 * DAY)]) {
      expect(
        nextReturnCheckAt({ settledAt, now, windowSeconds: 3600 })
      ).toBeNull()
    }
    expect(
      nextReturnCheckAt({ settledAt, now: at(0), windowSeconds: 0 })
    ).toBeNull()
  })

  it('asks about a hundred times over 60 days, and once at the very end', () => {
    const windowSeconds = BANK_RETURN_WINDOW_HOURS * 3600
    const checks: Date[] = []
    let next = nextReturnCheckAt({ settledAt, now: settledAt, windowSeconds })
    while (next) {
      checks.push(next)
      next = nextReturnCheckAt({ settledAt, now: next, windowSeconds })
    }
    // 10 in the first five minutes, about 24 more in the first day, then
    // one a day
    expect(checks.length).toBeGreaterThan(85)
    expect(checks.length).toBeLessThan(100)
    expect(checks.at(-1)).toEqual(at(windowSeconds))
    for (const [index, check] of checks.entries()) {
      expect(check.getTime()).toBeGreaterThan(
        (checks[index - 1] ?? settledAt).getTime()
      )
    }
  })

  it('refuses a window that is not a whole number of seconds', () => {
    expect(() =>
      nextReturnCheckAt({ settledAt, now: settledAt, windowSeconds: -1 })
    ).toThrow(RangeError)
    expect(() =>
      nextReturnCheckAt({ settledAt, now: settledAt, windowSeconds: 1.5 })
    ).toThrow(RangeError)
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

  it('key the checks after a resume apart from the ones before it', () => {
    // A resumed transfer counts its checks from one again
    expect(statusDueEvent('t1', 3, 1)).toMatchObject({
      key: 'check:1.3',
      payload: { attempt: 3 },
    })
    expect(statusDueEvent('t1', 3, 2).key).not.toBe(
      statusDueEvent('t1', 3, 1).key
    )
    expect(statusDueEvent('t1', 3, 0).key).toBe('check:3')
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
