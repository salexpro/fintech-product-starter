import fc from 'fast-check'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { ASSET_CODES } from '../money/assets'
import {
  accountDefinition,
  balanceDelta,
  customerAccountCode,
  isAccountCode,
  PLATFORM_ACCOUNTS,
} from './accounts'
import { BUCKETS } from './buckets'
import {
  buildJournal,
  credit,
  debit,
  LedgerError,
  netByAsset,
  reverseJournal,
  uniqHash,
  type Entry,
  type JournalDraft,
} from './journal'

const alice = customerAccountCode('0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a')
const bank = PLATFORM_ACCOUNTS.bank.code

const draft = (overrides: Partial<JournalDraft> = {}): JournalDraft => ({
  kind: 'deposit.settled',
  reference: 'trf_1',
  entries: [
    debit(bank, 'USD', 'available', 500n),
    credit(alice, 'USD', 'available', 500n),
  ],
  ...overrides,
})

const codeOf = (attempt: () => unknown) => {
  try {
    attempt()
  } catch (error) {
    if (error instanceof LedgerError) return error.code
    throw error
  }
  return undefined
}

/** Any balanced set of entries: pairs that move an amount between two places. */
const balancedEntries = fc
  .uniqueArray(
    fc.record({
      account: fc.constantFrom(
        alice,
        customerAccountCode('bob'),
        bank,
        PLATFORM_ACCOUNTS.reserve.code,
        PLATFORM_ACCOUNTS.circulation.code
      ),
      asset: fc.constantFrom(...ASSET_CODES),
      bucket: fc.constantFrom(...BUCKETS),
    }),
    {
      minLength: 2,
      maxLength: 8,
      selector: (place) => `${place.account}|${place.asset}|${place.bucket}`,
    }
  )
  .chain((places) => {
    // Pair places that share an asset; each pair moves one amount.
    const byAsset = new Map<string, typeof places>()
    for (const place of places) {
      byAsset.set(place.asset, [...(byAsset.get(place.asset) ?? []), place])
    }
    const pairs = [...byAsset.values()].flatMap((group) =>
      Array.from({ length: Math.floor(group.length / 2) }, (_, index) => [
        group[index * 2],
        group[index * 2 + 1],
      ])
    )
    return fc
      .array(fc.bigInt({ min: 1n, max: 10n ** 20n }), {
        minLength: pairs.length,
        maxLength: pairs.length,
      })
      .map((amounts) =>
        pairs.flatMap(([from, to], index): Entry[] => [
          { ...from, direction: 'debit', amount: amounts[index] },
          { ...to, direction: 'credit', amount: amounts[index] },
        ])
      )
  })
  .filter((entries) => entries.length >= 2)

describe('buildJournal', () => {
  it('accepts a balanced journal and adds its hash', () => {
    const journal = buildJournal(draft())
    expect(journal.uniqHash).toMatch(/^[0-9a-f]{64}$/)
    expect(journal.entries).toHaveLength(2)
    expect(Object.isFrozen(journal)).toBe(true)
    expect(Object.isFrozen(journal.entries[0])).toBe(true)
  })

  it('refuses fewer than two entries', () => {
    expect(codeOf(() => buildJournal(draft({ entries: [] })))).toBe(
      'TOO_FEW_ENTRIES'
    )
    expect(
      codeOf(() =>
        buildJournal(draft({ entries: [debit(bank, 'USD', 'available', 1n)] }))
      )
    ).toBe('TOO_FEW_ENTRIES')
  })

  it.each([0n, -1n, 10n ** 38n])('refuses the amount %s', (amount) => {
    const entries = [
      debit(bank, 'USD', 'available', amount),
      credit(alice, 'USD', 'available', amount),
    ]
    expect(codeOf(() => buildJournal(draft({ entries })))).toBe(
      'INVALID_AMOUNT'
    )
  })

  it('refuses an amount that is a number, even a whole one', () => {
    const entries = [
      debit(bank, 'USD', 'available', 5 as unknown as bigint),
      credit(alice, 'USD', 'available', 5 as unknown as bigint),
    ]
    expect(codeOf(() => buildJournal(draft({ entries })))).toBe(
      'INVALID_AMOUNT'
    )
  })

  it('refuses debits that do not equal credits', () => {
    const entries = [
      debit(bank, 'USD', 'available', 500n),
      credit(alice, 'USD', 'available', 499n),
    ]
    expect(codeOf(() => buildJournal(draft({ entries })))).toBe('UNBALANCED')
  })

  it('balances each asset on its own', () => {
    // 500 of one asset against 500 of another is not a balanced journal
    const entries = [
      debit(bank, 'USD', 'available', 500n),
      credit(alice, 'ACUSD', 'available', 500n),
    ]
    expect(codeOf(() => buildJournal(draft({ entries })))).toBe('UNBALANCED')
  })

  it('refuses the same account bucket twice', () => {
    const entries = [
      debit(bank, 'USD', 'available', 500n),
      credit(alice, 'USD', 'available', 250n),
      credit(alice, 'USD', 'available', 250n),
    ]
    expect(codeOf(() => buildJournal(draft({ entries })))).toBe(
      'DUPLICATE_ENTRY'
    )
  })

  it('refuses unknown accounts, assets, buckets and directions', () => {
    const base = debit(bank, 'USD', 'available', 5n)
    const other = credit(alice, 'USD', 'available', 5n)
    const broken = (patch: object) =>
      codeOf(() =>
        buildJournal(
          draft({ entries: [{ ...base, ...patch } as Entry, other] })
        )
      )
    expect(broken({ account: 'bank' })).toBe('INVALID_ACCOUNT')
    expect(broken({ account: 'plat:Bank' })).toBe('INVALID_ACCOUNT')
    expect(broken({ asset: 'EUR' })).toBe('INVALID_ASSET')
    expect(broken({ bucket: 'spare' })).toBe('INVALID_BUCKET')
    expect(broken({ direction: 'sideways' })).toBe('INVALID_DIRECTION')
  })

  it('refuses a kind or reference it cannot store', () => {
    for (const kind of ['', 'Deposit', 'deposit settled', 'deposit.', '.x']) {
      expect(codeOf(() => buildJournal(draft({ kind })))).toBe('INVALID_KIND')
    }
    for (const reference of ['', ' trf', 'x'.repeat(129)]) {
      expect(codeOf(() => buildJournal(draft({ reference })))).toBe(
        'INVALID_REFERENCE'
      )
    }
    expect(codeOf(() => buildJournal(draft({ reverses: 'abc' })))).toBe(
      'INVALID_REVERSES'
    )
  })

  it('accepts any balanced journal', () => {
    fc.assert(
      fc.property(balancedEntries, (entries) => {
        const journal = buildJournal(draft({ entries }))
        for (const net of netByAsset(journal.entries).values()) {
          expect(net).toBe(0n)
        }
      })
    )
  })

  it('refuses any journal that is one unit off', () => {
    fc.assert(
      fc.property(
        balancedEntries,
        fc.nat(),
        fc.constantFrom(1n, -1n),
        (entries, pick, nudge) => {
          const index = pick % entries.length
          const off = entries.map((entry, at) =>
            at === index ? { ...entry, amount: entry.amount + nudge } : entry
          )
          const code = codeOf(() => buildJournal(draft({ entries: off })))
          expect(['UNBALANCED', 'INVALID_AMOUNT']).toContain(code)
        }
      )
    )
  })
})

describe('uniqHash', () => {
  it('is the same whatever order the entries come in', () => {
    fc.assert(
      fc.property(
        balancedEntries.chain((entries) =>
          fc.tuple(
            fc.constant(entries),
            fc.shuffledSubarray(entries, { minLength: entries.length })
          )
        ),
        ([entries, shuffled]) => {
          expect(buildJournal(draft({ entries: shuffled })).uniqHash).toBe(
            buildJournal(draft({ entries })).uniqHash
          )
        }
      )
    )
  })

  it('ignores the memo', () => {
    expect(buildJournal(draft({ memo: 'first' })).uniqHash).toBe(
      buildJournal(draft({ memo: 'second' })).uniqHash
    )
  })

  it('changes with the kind, the reference and every part of an entry', () => {
    const base = buildJournal(draft()).uniqHash
    const variants = [
      draft({ kind: 'deposit.initiated' }),
      draft({ reference: 'trf_2' }),
      draft({
        entries: [
          debit(bank, 'USD', 'available', 501n),
          credit(alice, 'USD', 'available', 501n),
        ],
      }),
      draft({
        entries: [
          debit(bank, 'USD', 'pending', 500n),
          credit(alice, 'USD', 'available', 500n),
        ],
      }),
      draft({
        entries: [
          debit(bank, 'ACUSD', 'available', 500n),
          credit(alice, 'ACUSD', 'available', 500n),
        ],
      }),
      draft({
        entries: [
          credit(bank, 'USD', 'available', 500n),
          debit(alice, 'USD', 'available', 500n),
        ],
      }),
    ]
    const hashes = variants.map((variant) => buildJournal(variant).uniqHash)
    expect(new Set([base, ...hashes]).size).toBe(variants.length + 1)
  })

  it('cannot be confused by separators inside a field', () => {
    expect(uniqHash('a.b', 'c', [])).not.toBe(uniqHash('a', 'b.c', []))
    expect(uniqHash('a', 'b","c', [])).not.toBe(uniqHash('a","b', 'c', []))
  })

  it('is the SHA-256 of a documented canonical form', () => {
    const canonical = JSON.stringify([
      'journal.v1',
      'deposit.settled',
      'trf_1',
      [
        [alice, 'USD', 'available', 'credit', '500'],
        [bank, 'USD', 'available', 'debit', '500'],
      ],
    ])
    expect(buildJournal(draft()).uniqHash).toBe(
      createHash('sha256').update(canonical).digest('hex')
    )
  })

  it('is stable across releases', () => {
    // If this value changes, journals already posted would post again.
    expect(buildJournal(draft()).uniqHash).toBe(
      '39d6904f47862b5d2c5b32e205e0f7fad42ac6248a864b50a2ae372e608e971d'
    )
  })
})

describe('reverseJournal', () => {
  it('swaps every side and points at the original', () => {
    const original = buildJournal(draft())
    const reversal = reverseJournal(original)
    expect(reversal.kind).toBe('deposit.settled.reverted')
    expect(reversal.reference).toBe(original.reference)
    expect(reversal.reverses).toBe(original.uniqHash)
    expect(reversal.uniqHash).not.toBe(original.uniqHash)
    expect(reversal.entries).toEqual(
      original.entries.map((entry) => ({
        ...entry,
        direction: entry.direction === 'debit' ? 'credit' : 'debit',
      }))
    )
  })

  it('cancels the original exactly, for any journal', () => {
    fc.assert(
      fc.property(balancedEntries, (entries) => {
        const original = buildJournal(draft({ entries }))
        const totals = new Map<string, bigint>()
        for (const journal of [original, reverseJournal(original)]) {
          for (const entry of journal.entries) {
            const key = `${entry.account}|${entry.asset}|${entry.bucket}`
            const signed =
              entry.direction === 'debit' ? entry.amount : -entry.amount
            totals.set(key, (totals.get(key) ?? 0n) + signed)
          }
        }
        expect([...totals.values()].every((total) => total === 0n)).toBe(true)
      })
    )
  })
})

describe('accounts', () => {
  it('builds and recognises account codes', () => {
    expect(alice).toBe('cust:0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a')
    expect(customerAccountCode('ABC')).toBe('cust:abc')
    expect(isAccountCode('plat:bank')).toBe(true)
    expect(isAccountCode('bank')).toBe(false)
    expect(() => customerAccountCode('')).toThrow(RangeError)
    expect(() => customerAccountCode('a b')).toThrow(RangeError)
  })

  it('knows the rules of customer and platform accounts', () => {
    expect(accountDefinition(alice)).toMatchObject({
      kind: 'customer',
      normalSide: 'credit',
      allowNegative: false,
    })
    expect(accountDefinition('plat:bank').normalSide).toBe('debit')
    expect(accountDefinition('plat:clearing').allowNegative).toBe(true)
    expect(() => accountDefinition('plat:nowhere')).toThrow(RangeError)
  })

  it('never lets a platform definition go negative unless it says so', () => {
    const negative = Object.values(PLATFORM_ACCOUNTS)
      .filter((account) => account.allowNegative)
      .map((account) => account.code)
    expect(negative).toEqual(['plat:clearing'])
  })

  it('grows a balance on its normal side and shrinks it on the other', () => {
    const entry = { direction: 'credit', amount: 5n } as const
    expect(balanceDelta(entry, 'credit')).toBe(5n)
    expect(balanceDelta(entry, 'debit')).toBe(-5n)
  })
})
