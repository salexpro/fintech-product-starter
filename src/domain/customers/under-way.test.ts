import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { CONVERSION_STATES } from '../conversions/conversion'
import { ORDER_STATES } from '../orders/order'
import { STATES_BY_KIND, TRANSFER_STATES } from '../transfers/states'
import {
  CONVERSION_STATES_UNDER_WAY,
  FREEZE_EFFECTS,
  freezeOutcomeOf,
  ORDER_STATES_UNDER_WAY,
  TRANSFER_STATES_UNDER_WAY,
  type UnderWayFacts,
} from './under-way'

type TransferFacts = Extract<UnderWayFacts, { type: 'transfer' }>

const payout = (facts: Partial<TransferFacts> = {}) =>
  freezeOutcomeOf({
    type: 'transfer',
    kind: 'withdrawal',
    rail: 'bank',
    state: 'created',
    parkedFrom: null,
    mayHaveLeft: false,
    ...facts,
  })

describe('the states that are under way', () => {
  it('are all but the ends', () => {
    const ends = <State extends string>(
      all: readonly State[],
      underWay: readonly string[]
    ) => all.filter((state) => !underWay.includes(state))
    expect(ends(TRANSFER_STATES, TRANSFER_STATES_UNDER_WAY).sort()).toEqual([
      'failed',
      'rejected',
      'returned',
      'settled',
    ])
    expect(ends(ORDER_STATES, ORDER_STATES_UNDER_WAY).sort()).toEqual([
      'cancelled',
      'expired',
      'filled',
      'rejected',
    ])
    expect(ends(CONVERSION_STATES, CONVERSION_STATES_UNDER_WAY).sort()).toEqual(
      ['confirmed', 'failed']
    )
  })
})

describe('what a freeze does to a payout', () => {
  it('stops it at every step before its hand-over', () => {
    for (const state of [
      'created',
      'held',
      'exchanging',
      'submitting',
    ] as const) {
      expect(payout({ state }).effect, state).toBe('stops')
      expect(payout({ state, rail: 'chain' }).effect, state).toBe('stops')
    }
  })

  it('cannot call back what went out', () => {
    expect(payout({ state: 'submitted' }).effect).toBe('left')
    // Parked while the bank was asked about it: the bank has it
    expect(
      payout({ state: 'parked', parkedFrom: 'submitted', mayHaveLeft: false })
        .effect
    ).toBe('left')
  })

  it('never says that nothing left when an earlier try may have got through', () => {
    for (const facts of [
      { state: 'submitting' },
      { state: 'parked', parkedFrom: 'submitting' },
    ] as const) {
      const bank = payout({ ...facts, mayHaveLeft: true })
      expect(bank.effect).toBe('unknown')
      expect(bank.after).toMatch(/Ask the bank/)
      const chain = payout({ ...facts, rail: 'chain', mayHaveLeft: true })
      expect(chain.after).toMatch(/Ask the custodian/)
    }
  })
})

describe('what a freeze does to money that comes in', () => {
  it('leaves a deposit alone that the bank has', () => {
    for (const state of ['submitted', 'pending', 'parked'] as const) {
      expect(payout({ kind: 'deposit', state }).effect, state).toBe('stays')
    }
    expect(payout({ kind: 'deposit', mayHaveLeft: true }).effect).toBe('stays')
  })

  it('ends one the bank was never asked for', () => {
    expect(payout({ kind: 'deposit' }).effect).toBe('stops')
  })
})

describe('what a freeze does to an order and a conversion', () => {
  it('has an order cancelled wherever it is', () => {
    for (const state of ORDER_STATES_UNDER_WAY) {
      for (const mayHaveLeft of [true, false]) {
        const { effect } = freezeOutcomeOf({
          type: 'order',
          state,
          mayHaveLeft,
        })
        expect(effect, state).toBe('stops')
      }
    }
  })

  it('stops a conversion only before the issuer may have it', () => {
    const conversion = (state: 'locked' | 'submitted', mayHaveLeft: boolean) =>
      freezeOutcomeOf({ type: 'conversion', state, mayHaveLeft }).effect
    expect(conversion('locked', false)).toBe('stops')
    expect(conversion('locked', true)).toBe('stays')
    expect(conversion('submitted', false)).toBe('stays')
  })
})

describe('the words for it', () => {
  /** Every record under way there can be, by what the answer depends on. */
  const everything: UnderWayFacts[] = [
    ...(['deposit', 'withdrawal'] as const).flatMap((kind) =>
      (['bank', 'chain'] as const).flatMap((rail) =>
        STATES_BY_KIND[kind].flatMap((state) =>
          [true, false].flatMap((mayHaveLeft) =>
            (state === 'parked'
              ? STATES_BY_KIND[kind].filter((from) => from !== 'parked')
              : [null]
            ).map((parkedFrom): UnderWayFacts => ({
              type: 'transfer',
              kind,
              rail,
              state,
              parkedFrom,
              mayHaveLeft,
            }))
          )
        )
      )
    ),
    ...ORDER_STATES_UNDER_WAY.flatMap((state) =>
      [true, false].map((mayHaveLeft): UnderWayFacts => ({
        type: 'order',
        state,
        mayHaveLeft,
      }))
    ),
    ...CONVERSION_STATES_UNDER_WAY.flatMap((state) =>
      [true, false].map((mayHaveLeft): UnderWayFacts => ({
        type: 'conversion',
        state,
        mayHaveLeft,
      }))
    ),
  ]

  it('say it before and after, in a sentence', () => {
    for (const facts of everything) {
      const { effect, before, after } = freezeOutcomeOf(facts)
      expect(FREEZE_EFFECTS).toContain(effect)
      expect(before).toMatch(/^[A-Z].*\.$/)
      // What has happened is not told as something a freeze would do
      expect(after).not.toMatch(/\bA freeze\b/)
    }
  })

  it('are the ones in the docs', () => {
    const rows = readFileSync(
      new URL('../../../docs/flows/account-freeze.md', import.meta.url),
      'utf8'
    )
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map((line) => line.split('|').map((cell) => cell.trim()))
    for (const facts of everything) {
      const { effect, before, after } = freezeOutcomeOf(facts)
      if (before === 'It has ended.') continue
      expect(
        rows.some(
          (cells) =>
            cells.at(-4) === `\`${effect}\`` &&
            cells.at(-3) === before &&
            cells.at(-2) === after
        ),
        `${effect}: ${before} ${after}`
      ).toBe(true)
    }
  })
})
