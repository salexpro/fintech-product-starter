import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { TransferState } from '../transfers/states'
import {
  decideLines,
  isOverdueAtBank,
  type LineDecision,
  type MatchingFacts,
  type Movement,
  type OpenLine,
  type TransferFacts,
} from './matching'
import { dayStatusOf, proofOf, type UnmatchedItem } from './proof'
import { signedAmount } from './statement'

const at = (day: number, hour = 12) =>
  new Date(Date.UTC(2026, 2, day, hour, 0, 0))
const NOW = at(10)

const line = (over: Partial<OpenLine> = {}): OpenLine => ({
  id: 'line_1',
  direction: 'in',
  amount: 100_00n,
  kind: 'deposit',
  bookedAt: at(9),
  providerReference: 'bank_1',
  ourReference: 'transfer_1',
  ...over,
})
const transfer = (over: Partial<TransferFacts> = {}): TransferFacts => ({
  id: 'transfer_1',
  kind: 'deposit',
  state: 'settled',
  providerReference: 'bank_1',
  asking: false,
  customerId: 'customer_1',
  ...over,
})
const movement = (over: Partial<Movement> = {}): Movement => ({
  journalId: 'journal_1',
  kind: 'deposit.settled',
  direction: 'in',
  amount: 100_00n,
  at: at(9),
  reference: 'transfer_1',
  used: false,
  ...over,
})
const none: MatchingFacts = {
  transfers: [],
  fills: [],
  orders: [],
  movements: [],
  taken: [],
}
const decide = (lines: OpenLine[], facts: Partial<MatchingFacts>, now = NOW) =>
  decideLines({ lines, now, ...none, ...facts })
const short = (decision: LineDecision) =>
  decision.type === 'break'
    ? decision.breakType
    : 'rule' in decision
      ? decision.rule
      : decision.type

describe('the rules that match a line', () => {
  it('matches by the reference of the bank and the kind of line', () => {
    expect(
      decide([line()], { transfers: [transfer()], movements: [movement()] })
    ).toEqual([
      {
        type: 'match',
        lineId: 'line_1',
        journalId: 'journal_1',
        rule: 'bank_reference',
      },
    ])
  })

  it('keeps a payout apart from its return', () => {
    const payout = {
      kind: 'withdrawal',
      state: 'returned',
    } satisfies Partial<TransferFacts>
    const decisions = decide(
      [
        line({ id: 'out', kind: 'payout', direction: 'out' }),
        line({ id: 'back', kind: 'return', direction: 'in' }),
      ],
      {
        transfers: [transfer(payout)],
        movements: [
          movement({
            journalId: 'reverted',
            kind: 'withdrawal.settled.reverted',
          }),
          movement({
            journalId: 'settled',
            kind: 'withdrawal.settled',
            direction: 'out',
          }),
        ],
      }
    )
    expect(decisions).toMatchObject([
      { lineId: 'out', journalId: 'settled' },
      { lineId: 'back', journalId: 'reverted' },
    ])
  })

  it('falls back to our own id only where no reference contradicts it', () => {
    const settledByHand = {
      transfers: [transfer({ providerReference: null })],
      movements: [movement()],
    }
    expect(
      decide([line({ providerReference: null })], settledByHand).map(short)
    ).toEqual(['our_reference'])
    // The bank took it and its answer was lost
    expect(decide([line()], settledByHand).map(short)).toEqual([
      'our_reference',
    ])
    // Another reference of the bank is stored: this line is not its own
    expect(
      decide([line({ providerReference: 'bank_2' })], {
        transfers: [transfer()],
        movements: [movement()],
      }).map(short)
    ).toEqual(['unknown_at_bank'])
  })

  it('matches nothing by a reference that names two records', () => {
    expect(
      decide([line()], {
        transfers: [transfer(), transfer({ id: 'transfer_2' })],
        movements: [movement()],
      }).map(short)
    ).toEqual(['unknown_at_bank'])
  })

  it('matches the cash of one fill, and of no other', () => {
    const settlement = line({
      kind: 'broker_settlement',
      direction: 'out',
      providerReference: 'fill_a',
      ourReference: 'order_1',
    })
    const facts = {
      orders: [{ id: 'order_1', working: false, customerId: 'customer_1' }],
      movements: [
        movement({
          kind: 'trade.settled',
          reference: 'our_fill',
          direction: 'out',
        }),
      ],
    }
    const fill = {
      id: 'our_fill',
      providerFillId: 'fill_a',
      orderId: 'order_1',
      customerId: 'customer_1',
    }
    expect(
      decide([settlement], { ...facts, fills: [fill] }).map(short)
    ).toEqual(['broker_fill'])
    // The order is ours and the fill has not been taken in
    expect(decide([settlement], facts).map(short)).toEqual(['not_in_ledger'])
    expect(
      decide([settlement], {
        ...facts,
        orders: [{ ...facts.orders[0], working: true }],
      }).map(short)
    ).toEqual(['late'])
  })

  it('pairs an in and an out of a transfer the ledger never booked', () => {
    const lines = [
      line({ id: 'in' }),
      line({ id: 'out', kind: 'return', direction: 'out' }),
    ]
    expect(
      decide(lines, { transfers: [transfer({ state: 'returned' })] })
    ).toEqual([
      { type: 'pair', lineId: 'in', otherLineId: 'out', rule: 'in_and_out' },
      { type: 'pair', lineId: 'out', otherLineId: 'in', rule: 'in_and_out' },
    ])
    // Not while it may still be booked, and not for unequal amounts
    expect(
      decide(lines, {
        transfers: [transfer({ state: 'pending', asking: true })],
      }).map(short)
    ).toEqual(['late', 'late'])
    expect(
      decide([lines[0], { ...lines[1], amount: 99_00n }], {
        transfers: [transfer({ state: 'returned' })],
      }).map(short)
    ).toEqual(['not_in_ledger', 'not_in_ledger'])
  })

  it('never goes by the amount and the date alone', () => {
    expect(
      decide([line({ providerReference: null, ourReference: null })], {
        transfers: [transfer()],
        movements: [movement()],
      }).map(short)
    ).toEqual(['unknown_at_bank'])
  })
})

describe('what a line without a match is', () => {
  it('names a second line with the same reference, whatever its amount', () => {
    const facts = { transfers: [transfer()], movements: [movement()] }
    expect(decide([line(), line({ id: 'line_2' })], facts).map(short)).toEqual([
      'bank_reference',
      'duplicate_at_bank',
    ])
    // The right amount comes second, and is still the match
    expect(
      decide([line({ amount: 99_00n }), line({ id: 'line_2' })], facts).map(
        short
      )
    ).toEqual(['duplicate_at_bank', 'bank_reference'])
    // The first one was matched by an earlier run
    expect(
      decide([line({ id: 'line_2' })], {
        ...facts,
        movements: [movement({ used: true })],
        taken: [line()],
      }).map(short)
    ).toEqual(['duplicate_at_bank'])
  })

  it('is booked twice when the journal has its line, whatever the reference', () => {
    // Settled by hand, and paid under two references that both give our id
    const lines = [
      line({ id: 'r1', providerReference: 'bank_1' }),
      line({ id: 'r2', providerReference: 'bank_2' }),
    ]
    const facts = {
      transfers: [transfer({ providerReference: null })],
      movements: [movement()],
    }
    expect(decide(lines, facts).map(short)).toEqual([
      'our_reference',
      'duplicate_at_bank',
    ])
    expect(
      decide([lines[1]], {
        ...facts,
        movements: [movement({ used: true })],
        taken: [lines[0]],
      }).map(short)
    ).toEqual(['duplicate_at_bank'])
  })

  it('takes both sides when only the amounts differ', () => {
    expect(
      decide([line({ amount: 99_00n })], {
        transfers: [transfer()],
        movements: [movement()],
      })
    ).toEqual([
      {
        type: 'break',
        lineId: 'line_1',
        breakType: 'amount_differs',
        journalId: 'journal_1',
        owner: {
          customerId: 'customer_1',
          transferId: 'transfer_1',
          orderId: null,
        },
      },
    ])
  })

  it.each<[TransferState, boolean, string]>([
    ['submitted', true, 'late'],
    ['pending', true, 'late'],
    // Nothing in the background books these
    ['parked', false, 'not_in_ledger'],
    ['failed', false, 'not_in_ledger'],
  ])('for a transfer that is %s', (state, asking, expected) => {
    expect(
      decide([line()], { transfers: [transfer({ state, asking })] }).map(short)
    ).toEqual([expected])
  })

  it('waits for our side for three whole days and no longer', () => {
    const facts = { transfers: [transfer({ state: 'pending', asking: true })] }
    const booked = line({ bookedAt: at(6, 23) })
    expect(
      decide([booked], facts, new Date('2026-03-09T23:59:59.999Z')).map(short)
    ).toEqual(['late'])
    expect(
      decide([booked], facts, new Date('2026-03-10T00:00:00.000Z')).map(short)
    ).toEqual(['not_in_ledger'])
  })

  it('is a break at once for a return after the return watch', () => {
    const back = line({ kind: 'return', direction: 'out' })
    const facts = (asking: boolean) => ({
      transfers: [transfer({ asking })],
      movements: [movement({ used: true })],
      taken: [line()],
    })
    expect(decide([back], facts(true)).map(short)).toEqual(['late'])
    expect(decide([back], facts(false)).map(short)).toEqual(['not_in_ledger'])
  })
})

describe('a journal the bank does not have', () => {
  it('is overdue once statements cover its date and three days more', () => {
    const settled = at(5, 15)
    expect(isOverdueAtBank(settled, at(8, 23))).toBe(false)
    expect(isOverdueAtBank(settled, at(9, 0))).toBe(true)
  })
})

/** What the bank gets wrong about one transfer. */
const FAULTS = ['none', 'omitted', 'doubled', 'short', 'no_reference'] as const
type Fault = (typeof FAULTS)[number]

interface Story {
  cents: bigint
  kind: 'deposit' | 'withdrawal'
  fault: Fault
}

const stories = fc.array(
  fc.record<Story>({
    // Few amounts, so that many are equal
    cents: fc.constantFrom(500n, 700n, 900n),
    kind: fc.constantFrom('deposit', 'withdrawal'),
    fault: fc.constantFrom(...FAULTS),
  }),
  { maxLength: 12 }
)

/** The books of both sides, all of it on one old day. */
function booksOf(list: readonly Story[]) {
  const lines: OpenLine[] = []
  const movements: Movement[] = []
  const transfers: TransferFacts[] = []
  for (const [index, { cents, kind, fault }] of list.entries()) {
    const id = `t${index}`
    const direction = kind === 'deposit' ? 'in' : 'out'
    transfers.push(transfer({ id, kind, providerReference: `ref_${id}` }))
    movements.push(
      movement({
        journalId: `j_${id}`,
        kind: `${kind}.settled`,
        direction,
        amount: cents,
        reference: id,
        at: at(2),
      })
    )
    const booked = line({
      id: `l_${id}`,
      kind: kind === 'deposit' ? 'deposit' : 'payout',
      direction,
      amount: fault === 'short' ? cents - 100n : cents,
      bookedAt: at(2),
      providerReference: fault === 'no_reference' ? null : `ref_${id}`,
      ourReference: fault === 'no_reference' ? null : id,
    })
    if (fault !== 'omitted') lines.push(booked)
    if (fault === 'doubled') lines.push({ ...booked, id: `l_${id}_again` })
  }
  return { lines, movements, transfers }
}

describe('for any set of transfers and any faults of the bank', () => {
  it('uses each line and journal at most once, and never unequal ones', () => {
    fc.assert(
      fc.property(stories, (list) => {
        const { lines, ...facts } = booksOf(list)
        const matched = decide(lines, facts).flatMap((one) =>
          one.type === 'match' ? [one] : []
        )
        expect(new Set(matched.map((one) => one.lineId)).size).toBe(
          matched.length
        )
        expect(new Set(matched.map((one) => one.journalId)).size).toBe(
          matched.length
        )
        for (const { lineId, journalId } of matched) {
          const bank = lines.find((one) => one.id === lineId)!
          const ours = facts.movements.find(
            (one) => one.journalId === journalId
          )!
          expect(signedAmount(bank)).toBe(signedAmount(ours))
        }
      })
    )
  })

  it('gives the same result in any order', () => {
    const shuffled = stories.chain((list) => {
      const { lines } = booksOf(list)
      return fc.tuple(
        fc.constant(list),
        fc.shuffledSubarray(lines, { minLength: lines.length })
      )
    })
    const byLine = (decisions: LineDecision[]) =>
      [...decisions].sort((a, b) => (a.lineId < b.lineId ? -1 : 1))
    fc.assert(
      fc.property(shuffled, ([list, lines]) => {
        const { lines: inOrder, ...facts } = booksOf(list)
        expect(byLine(decide(lines, facts))).toEqual(
          byLine(decide(inOrder, facts))
        )
      })
    )
  })

  it('finds exactly the faults, and leaves nothing unexplained', () => {
    const NO_BREAKS: string[] = []
    const breaksOf: Record<Fault, string[]> = {
      none: NO_BREAKS,
      omitted: ['not_at_bank'],
      doubled: ['duplicate_at_bank'],
      short: ['amount_differs'],
      no_reference: ['unknown_at_bank', 'not_at_bank'],
    }
    fc.assert(
      fc.property(stories, (list) => {
        const { lines, ...facts } = booksOf(list)
        const decisions = decide(lines, facts)
        const taken = new Set(
          decisions.flatMap((one) =>
            'journalId' in one && one.journalId ? [one.journalId] : []
          )
        )
        const missing = facts.movements.filter(
          (one) =>
            !taken.has(one.journalId) && isOverdueAtBank(one.at, at(9, 0))
        )
        const found = [
          ...decisions.flatMap((one) =>
            one.type === 'break' ? [one.breakType] : []
          ),
          ...missing.map(() => 'not_at_bank'),
        ]
        expect(found.sort()).toEqual(
          list.flatMap(({ fault }) => breaksOf[fault]).sort()
        )

        // The proof of that day, with every break open
        const matchedJournals = new Set(
          decisions.flatMap((one) =>
            one.type === 'match' ? [one.journalId] : []
          )
        )
        const unmatched: UnmatchedItem[] = [
          ...lines
            .filter((_, index) => decisions[index].type !== 'match')
            .map((one) => ({
              side: 'bank' as const,
              at: one.bookedAt,
              difference: signedAmount(one),
              breakState: 'open' as const,
              seen: true,
            })),
          ...facts.movements
            .filter((one) => !matchedJournals.has(one.journalId))
            .map((one) => ({
              side: 'ledger' as const,
              at: one.at,
              difference: -signedAmount(one),
              breakState: 'open' as const,
              seen: true,
            })),
        ]
        const sum = (sides: { direction: 'in' | 'out'; amount: bigint }[]) =>
          sides.reduce((total, one) => total + signedAmount(one), 0n)
        const proof = proofOf({
          cutoff: at(3, 0),
          bank: sum(lines),
          ledger: sum(facts.movements),
          atOpening: 0n,
          crossing: 0n,
          unmatched,
          check: { at: NOW, coveredTo: at(9, 0) },
        })
        expect(proof.unexplained).toBe(0n)
        expect(proof.openBreaks).toBe(proof.difference)
        expect(
          dayStatusOf(
            proof,
            unmatched.map(() => ({ standing: 'open' as const, ofTheDay: true }))
          )
        ).toBe(found.length > 0 ? 'open' : 'clean')
      })
    )
  })
})
