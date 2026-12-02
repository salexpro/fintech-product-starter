import { describe, expect, it } from 'vitest'

import { OUTBOX_STATUSES, type OutboxStatus } from '~domain/outbox/events'

import { outboxEventVersion } from './ops-events'

// What stands in for an event's row version. No database here: the
// route that compares it is tested in outbox.integration.test.ts.

const MAX = 33

/** Every state an event can be in over a few requeues. */
const states = [0, 1, 2, 3].flatMap((requeues) =>
  Array.from({ length: MAX + 1 }, (_, attempts) => attempts).flatMap(
    (attempts) =>
      OUTBOX_STATUSES.map((status: OutboxStatus) => ({
        requeues,
        attempts,
        status,
      }))
  )
)

describe('outboxEventVersion', () => {
  it('is a whole number of at least 1', () => {
    for (const state of states) {
      const version = outboxEventVersion(state, MAX)
      expect(Number.isSafeInteger(version)).toBe(true)
      expect(version).toBeGreaterThanOrEqual(1)
    }
  })

  it('gives every state its own number, across requeues', () => {
    const versions = states.map((state) => outboxEventVersion(state, MAX))
    expect(new Set(versions).size).toBe(states.length)
  })

  it('only goes up from one requeue to the next', () => {
    for (const requeues of [0, 1, 2]) {
      const before = states.filter((state) => state.requeues === requeues)
      const after = states.filter((state) => state.requeues === requeues + 1)
      const highestBefore = Math.max(
        ...before.map((state) => outboxEventVersion(state, MAX))
      )
      const lowestAfter = Math.min(
        ...after.map((state) => outboxEventVersion(state, MAX))
      )
      expect(lowestAfter).toBeGreaterThan(highestBefore)
    }
  })

  it('tells an event that died again from the copy taken before its requeue', () => {
    const dead = { status: 'dead' as const, attempts: MAX }
    expect(outboxEventVersion({ ...dead, requeues: 1 }, MAX)).not.toBe(
      outboxEventVersion({ ...dead, requeues: 0 }, MAX)
    )
  })

  it('keeps the numbers of an event that was never requeued', () => {
    expect(
      outboxEventVersion({ status: 'dead', attempts: 33, requeues: 0 }, MAX)
    ).toBe(136)
    expect(
      outboxEventVersion({ status: 'pending', attempts: 0, requeues: 0 }, MAX)
    ).toBe(1)
  })
})
