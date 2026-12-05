import { describe, expect, it } from 'vitest'

import { lastMoveOf, movesByItself } from './transfers-query'

describe('movesByItself', () => {
  it('is true while a transfer is under way', () => {
    for (const state of ['created', 'submitting', 'submitted'] as const) {
      expect(
        movesByItself({ kind: 'withdrawal', state, nextAttemptAt: null })
      ).toBe(true)
    }
    expect(
      movesByItself({ kind: 'deposit', state: 'pending', nextAttemptAt: null })
    ).toBe(true)
  })

  it('is false while it waits for a person, and once it is over', () => {
    for (const state of ['held', 'parked', 'failed', 'returned'] as const) {
      expect(
        movesByItself({ kind: 'withdrawal', state, nextAttemptAt: null })
      ).toBe(false)
    }
  })

  it('is true for a settled bank deposit while its return window is open', () => {
    const settled = { kind: 'deposit', state: 'settled' } as const
    expect(
      movesByItself({ ...settled, nextAttemptAt: '2026-03-02T10:00:00Z' })
    ).toBe(true)
    expect(movesByItself({ ...settled, nextAttemptAt: null })).toBe(false)
  })
})

describe('lastMoveOf', () => {
  it('is the newest step, or when the transfer was made', () => {
    const createdAt = '2026-03-02T09:00:00.000Z'
    expect(lastMoveOf({ createdAt, timeline: [] })).toBe(createdAt)
    expect(
      lastMoveOf({
        createdAt,
        timeline: [
          { id: 'a', state: 'created', at: createdAt, title: 'Made' },
          {
            id: 'b',
            state: 'submitted',
            at: '2026-03-02T09:00:05.000Z',
            title: 'Sent',
          },
        ] as never,
      })
    ).toBe('2026-03-02T09:00:05.000Z')
  })
})
