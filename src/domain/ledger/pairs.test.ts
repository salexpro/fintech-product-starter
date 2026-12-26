import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { createBook } from './book'
import { buildJournal, credit, debit, LedgerError, type Entry } from './journal'
import { pairsOf, type Pair } from './pairs'
import * as templates from './templates'
import type { Template } from './templates'

/** Every posting template there is, one added later included. */
const all = Object.values(templates).filter(
  (value): value is typeof value & Template<never> =>
    typeof value === 'function' && 'kind' in value
)
const byKind = all.map((template) => [template.kind, template] as const)

const amounts = fc.bigInt({ min: 1n, max: 10n ** 12n })

/** What any template takes: each reads its own fields. */
const inputs = fc.record({
  transferId: fc.uuid(),
  conversionId: fc.uuid(),
  orderId: fc.uuid(),
  fillId: fc.uuid(),
  customerId: fc.uuid(),
  asset: fc.constantFrom('USD', 'ACUSD'),
  symbol: fc.constantFrom('ACME', 'NOVA', 'ORBT'),
  side: fc.constantFrom('buy', 'sell'),
  amount: amounts,
  usdAmount: amounts,
  quantity: amounts,
}) as fc.Arbitrary<unknown> as fc.Arbitrary<never>

/** The two entries each pair is. */
const legsOf = (pairs: readonly Pair[]) =>
  pairs.map(({ asset, amount, ...pair }) => [
    debit(pair.debit.account, asset, pair.debit.bucket, amount),
    credit(pair.credit.account, asset, pair.credit.bucket, amount),
  ])

/** What entries add up to on each side of each account bucket. */
function totals(entries: readonly Entry[]) {
  const sums: Record<string, bigint> = {}
  for (const { account, asset, bucket, direction, amount } of entries) {
    const key = [account, asset, bucket, direction].join('|')
    sums[key] = (sums[key] ?? 0n) + amount
  }
  return sums
}

/** Cuts a total into parts, each above zero. */
function split(total: bigint, cuts: readonly bigint[]) {
  const points = [...new Set(cuts.map((cut) => cut % total)), total]
    .filter((point) => point > 0n)
    .sort((a, b) => (a < b ? -1 : 1))
  return points.map((point, i) => point - (points[i - 1] ?? 0n))
}

// Journals with any number of entries on either side, in two assets. No
// template makes one like it, and one added later may
const journals = fc
  .array(
    fc.record({
      total: fc.bigInt({ min: 1n, max: 50n }),
      debits: fc.array(fc.bigInt({ min: 0n, max: 50n }), { maxLength: 3 }),
      credits: fc.array(fc.bigInt({ min: 0n, max: 50n }), { maxLength: 3 }),
    }),
    { minLength: 1, maxLength: 2 }
  )
  .map((sides) =>
    buildJournal({
      kind: 'test.any',
      reference: 'any',
      entries: sides.flatMap(({ total, debits, credits }, i) => {
        const asset = i === 0 ? 'USD' : 'ACUSD'
        return [
          ...split(total, debits).map((amount, n) =>
            debit(`plat:from${n}`, asset, 'available', amount)
          ),
          ...split(total, credits).map((amount, n) =>
            credit(`plat:to${n}`, asset, 'available', amount)
          ),
        ]
      }),
    })
  )

describe('pairsOf', () => {
  it.each(byKind)(
    '%s and its revert are exactly their pairs',
    (_, template) => {
      fc.assert(
        fc.property(inputs, (input) => {
          for (const journal of [template(input), template.revert(input)]) {
            const pairs = pairsOf(journal)
            expect(totals(legsOf(pairs).flat())).toEqual(
              totals(journal.entries)
            )
            expect(pairs).toHaveLength(journal.entries.length / 2)
          }
        })
      )
    }
  )

  it('gives any balanced journal as pairs above zero that are exactly its entries', () => {
    fc.assert(
      fc.property(journals, (journal) => {
        const pairs = pairsOf(journal)
        expect(totals(legsOf(pairs).flat())).toEqual(totals(journal.entries))
        for (const { amount } of pairs) expect(amount).toBeGreaterThan(0n)
      })
    )
  })

  it('meets a limit on a balance exactly when the journal does', () => {
    const funds = fc.array(fc.bigInt({ min: 0n, max: 50n }), {
      minLength: 4,
      maxLength: 4,
    })
    const refused = (attempt: () => void) => {
      try {
        attempt()
        return false
      } catch (error) {
        if (error instanceof LedgerError) return true
        throw error
      }
    }
    const seen = new Set<boolean>()
    fc.assert(
      fc.property(journals, funds, (journal, starting) => {
        // Every account starts with some money and may not go below zero
        const [whole, inPairs] = [0, 1].map(() => {
          const book = createBook((code) => ({
            code,
            kind: 'platform',
            normalSide: 'credit',
            allowNegative: code === 'plat:source',
            name: code,
          }))
          starting.forEach((amount, n) => {
            for (const asset of ['USD', 'ACUSD'] as const) {
              if (amount === 0n) continue
              book.apply(
                buildJournal({
                  kind: 'test.funding',
                  reference: `${asset} ${n}`,
                  entries: [
                    debit('plat:source', asset, 'available', amount),
                    credit(`plat:from${n}`, asset, 'available', amount),
                  ],
                })
              )
            }
          })
          return book
        })
        const byJournal = refused(() => whole.apply(journal))
        const byPairs = refused(() => {
          for (const entries of legsOf(pairsOf(journal))) {
            inPairs.apply(
              buildJournal({ kind: 'test.pair', reference: 'pair', entries })
            )
          }
        })
        expect(byPairs).toBe(byJournal)
        if (!byJournal) expect(inPairs.balances()).toEqual(whole.balances())
        seen.add(byJournal)
      })
    )
    expect(seen.size).toBe(2)
  })

  it('gives each template the pairs it always had, in the same order', () => {
    // The number of a pair is part of its id in the store. A change here
    // would make a retry of a journal already posted post it again
    const id = '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a'
    const input = {
      transferId: id,
      conversionId: id,
      orderId: id,
      fillId: id,
      customerId: id,
      asset: 'USD',
      symbol: 'ACME',
      side: 'buy',
      amount: 500n,
      usdAmount: 500n,
      quantity: 7n,
    } as never
    const lines = (template: Template<never>) =>
      pairsOf(template(input)).map(({ asset, amount, ...pair }) =>
        `${pair.debit.account} ${pair.debit.bucket} > ${pair.credit.account} ${pair.credit.bucket}: ${amount} ${asset}`.replaceAll(
          `cust:${id}`,
          'cust'
        )
      )
    expect(
      Object.fromEntries(
        byKind.map(([kind, template]) => [kind, lines(template)])
      )
    ).toEqual({
      'deposit.initiated': ['plat:bank pending > cust pending: 500 USD'],
      'deposit.settled': [
        'cust pending > cust available: 500 USD',
        'plat:bank available > plat:bank pending: 500 USD',
      ],
      'withdrawal.locked': ['cust available > cust locked: 500 USD'],
      'withdrawal.settled': ['cust locked > plat:bank available: 500 USD'],
      'conversion.mint.locked': ['cust available > cust locked: 500 USD'],
      'conversion.mint.reserved': [
        'cust locked > plat:reserve reserved: 500 USD',
      ],
      'conversion.mint.submitted': [
        'plat:circulation pending > cust due: 5000000 ACUSD',
      ],
      'conversion.mint.confirmed': [
        'cust due > cust available: 5000000 ACUSD',
        'plat:circulation circulation > plat:circulation pending: 5000000 ACUSD',
      ],
      'conversion.burn.locked': ['cust available > cust locked: 5000000 ACUSD'],
      'conversion.burn.reserved': [
        'plat:reserve reserved > plat:reserve due: 500 USD',
      ],
      'conversion.burn.submitted': [
        'plat:circulation pending > plat:circulation circulation: 5000000 ACUSD',
      ],
      'conversion.burn.confirmed': [
        'cust locked > plat:circulation pending: 5000000 ACUSD',
        'plat:reserve due > cust available: 500 USD',
      ],
      'trade.buy.locked': ['cust available > cust locked: 500 USD'],
      'trade.buy.filled': [
        'plat:broker available > cust available: 7 ACME',
        'cust locked > plat:clearing due: 500 USD',
      ],
      'trade.buy.released': ['cust locked > cust available: 500 USD'],
      'trade.sell.locked': ['cust available > cust locked: 7 ACME'],
      'trade.sell.filled': [
        'cust locked > plat:broker available: 7 ACME',
        'plat:clearing due > cust available: 500 USD',
      ],
      'trade.sell.released': ['cust locked > cust available: 7 ACME'],
      'trade.settled': ['plat:clearing due > plat:bank available: 500 USD'],
    })
  })
})
