import { describe, expect, it } from 'vitest'

import {
  dayStatusOf,
  proofOf,
  standingOf,
  type ItemStanding,
  type ProofInput,
  type UnmatchedItem,
} from './proof'

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 2, day, hour))

const item = (over: Partial<UnmatchedItem> = {}): UnmatchedItem => ({
  side: 'bank',
  at: at(9, 12),
  difference: 75_00n,
  breakState: null,
  seen: true,
  ...over,
})
const proof = (over: Partial<ProofInput> = {}) =>
  proofOf({
    cutoff: at(10),
    bank: 1_000_00n,
    ledger: 1_000_00n,
    crossing: 0n,
    atOpening: 0n,
    unmatched: [],
    check: { at: at(10, 1), coveredTo: at(10) },
    ...over,
  })

describe('where an unmatched side stands', () => {
  const when = { at: at(10, 1), coveredTo: at(10) }

  it('goes by its break first', () => {
    expect(standingOf(item({ breakState: 'open' }), when)).toBe('open')
    expect(standingOf(item({ breakState: 'resolved' }), when)).toBe('accepted')
  })

  it('waits within the grace, and is unexplained after it', () => {
    expect(standingOf(item(), when)).toBe('in_flight')
    expect(standingOf(item({ at: at(6, 12) }), when)).toBe('unexplained')
    const ledger = item({ side: 'ledger', at: at(6, 12) })
    expect(standingOf(ledger, when)).toBe('unexplained')
    // The statement of the last day of grace has not come
    expect(standingOf(ledger, { ...when, coveredTo: at(9) })).toBe('in_flight')
  })

  it('waits for the check that makes a break of it', () => {
    const past = item({ at: at(6, 12) })
    // Past its time since midnight, and the last check was before that
    expect(standingOf(past, { ...when, at: at(9, 23) })).toBe('in_flight')
    // It came in after the last check, or no check ran to its end yet
    expect(standingOf({ ...past, seen: false }, when)).toBe('in_flight')
    expect(standingOf(past, null)).toBe('in_flight')
  })
})

describe('the proof of a day', () => {
  it('is all zeros when both sides agree', () => {
    expect(proof()).toMatchObject({ difference: 0n, unexplained: 0n })
  })

  it('splits the difference by where each side stands', () => {
    expect(
      proof({
        bank: 1_074_00n,
        crossing: 20_00n,
        unmatched: [
          item({ breakState: 'open' }),
          item({ breakState: 'resolved', difference: -1_00n }),
          item({ side: 'ledger', difference: -20_00n }),
        ],
      })
    ).toEqual({
      bank: 1_074_00n,
      ledger: 1_000_00n,
      difference: 74_00n,
      inFlight: 0n,
      openBreaks: 75_00n,
      accepted: -1_00n,
      unexplained: 0n,
      atOpening: 0n,
    })
  })

  it('leaves out what was booked at or after the cut-off', () => {
    expect(
      proof({ unmatched: [item({ at: at(10), breakState: 'open' })] })
    ).toMatchObject({ openBreaks: 0n, unexplained: 0n })
  })

  it('shows what nothing accounts for', () => {
    expect(proof({ bank: 1_000_05n }).unexplained).toBe(5n)
    // One that should be a break by now does not hide as in flight
    expect(
      proof({ bank: 1_075_00n, unmatched: [item({ at: at(5) })] })
    ).toMatchObject({ inFlight: 0n, unexplained: 75_00n })
  })
})

describe('a difference from before the first statement', () => {
  it('stays in what is not explained, with its amount named', () => {
    expect(proof({ bank: 1_250_00n, atOpening: 250_00n })).toMatchObject({
      difference: 250_00n,
      unexplained: 250_00n,
      atOpening: 250_00n,
    })
    // Another amount that cancels it out by chance does not hide it
    expect(dayStatusOf({ unexplained: 0n, atOpening: 250_00n }, [])).toBe(
      'unexplained'
    )
  })
})

describe('the status of a day', () => {
  const fine = { unexplained: 0n, atOpening: 0n }
  const today = (standing: ItemStanding) => ({ standing, ofTheDay: true })
  const before = (standing: ItemStanding) => ({ standing, ofTheDay: false })

  it('takes the most urgent of what is unmatched', () => {
    expect(dayStatusOf(fine, [])).toBe('clean')
    expect(dayStatusOf(fine, [today('accepted')])).toBe('accepted')
    expect(dayStatusOf(fine, [before('accepted')])).toBe('accepted')
    expect(dayStatusOf(fine, [today('accepted'), before('open')])).toBe(
      'carried'
    )
    expect(dayStatusOf(fine, [before('in_flight')])).toBe('carried')
    expect(dayStatusOf(fine, [before('open'), today('in_flight')])).toBe(
      'waiting'
    )
    expect(dayStatusOf(fine, [today('in_flight'), today('open')])).toBe('open')
    expect(dayStatusOf({ ...fine, unexplained: 1n }, [today('open')])).toBe(
      'unexplained'
    )
  })

  it('goes by the items, also when they add up to nothing', () => {
    // A deposit and a withdrawal of one amount, both missing
    expect(dayStatusOf(fine, [today('in_flight'), today('in_flight')])).toBe(
      'waiting'
    )
    expect(
      dayStatusOf(fine, [today('unexplained'), today('unexplained')])
    ).toBe('unexplained')
  })
})
