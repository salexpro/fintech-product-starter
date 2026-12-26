import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { customerAccountCode, PLATFORM_ACCOUNTS } from '../ledger/accounts'
import { createBook } from '../ledger/book'
import { ASSETS } from '../money/assets'
import { PERSONA_KEYS } from './personas'
import { DEMO_FLOATS, demoToppedUp, shortfallOf } from './top-up'

const customerId = '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a'
const customer = customerAccountCode(customerId)
const { bank, reserve, circulation } = PLATFORM_ACCOUNTS

const holding = (usd: bigint, acusd: bigint) => [
  { asset: ASSETS.USD, available: usd },
  { asset: ASSETS.ACUSD, available: acusd },
]

describe('who the demo fills up, and by how much', () => {
  it('leaves someone who has enough alone, down to the last cent', () => {
    expect(shortfallOf('jordan', holding(200_00n, 200_000000n))).toBeNull()
    expect(shortfallOf('dana', holding(500_00n, 0n))).toBeNull()
  })

  it('fills up what ran low, and only that', () => {
    expect(shortfallOf('jordan', holding(199_99n, 500_000000n))).toEqual({
      usd: 800_01n,
      acusd: 0n,
    })
    expect(shortfallOf('jordan', holding(500_00n, 0n))).toEqual({
      usd: 0n,
      acusd: 2_000_00n,
    })
    // Never held any: the balance is not listed
    expect(shortfallOf('jordan', [])).toEqual({
      usd: 1_000_00n,
      acusd: 2_000_00n,
    })
  })

  it('makes ACUSD in whole cents, as a conversion does', () => {
    const { acusd } = shortfallOf('jordan', holding(500_00n, 12_345678n))!
    // 2,000.00 less 12.345678 is 1,987.654322
    expect(acusd).toBe(1_987_65n)
  })

  it('gives nothing to the people who show something else', () => {
    for (const key of PERSONA_KEYS) {
      if (key === 'jordan' || key === 'dana') continue
      expect(shortfallOf(key, []), key).toBeNull()
    }
  })

  it('is not low again right after', () => {
    for (const key of ['jordan', 'dana'] as const) {
      const { USD, ACUSD } = DEMO_FLOATS[key]!
      expect(shortfallOf(key, holding(USD.to, ACUSD?.to ?? 0n)), key).toBeNull()
    }
  })
})

describe('the journal of a top-up', () => {
  const amounts = fc
    .record({
      usd: fc.bigInt({ min: 0n, max: 10n ** 9n }),
      acusd: fc.bigInt({ min: 0n, max: 10n ** 9n }),
    })
    .filter(({ usd, acusd }) => usd + acusd > 0n)

  it('gives the customer the money, keeps the bank holding all that is owed, and backs every token', () => {
    fc.assert(
      fc.property(amounts, fc.uuid(), ({ usd, acusd }, topUpId) => {
        const book = createBook()
        const journal = demoToppedUp({ topUpId, customerId, usd, acusd })
        book.apply(journal)
        const of = (account: string, asset: 'USD' | 'ACUSD', bucket: string) =>
          journal.entries.find(
            (entry) =>
              entry.account === account &&
              entry.asset === asset &&
              entry.bucket === bucket
          )?.amount ?? 0n

        expect(journal.kind).toBe('demo.topped_up')
        expect(of(customer, 'USD', 'available')).toBe(usd)
        expect(of(customer, 'ACUSD', 'available')).toBe(acusd * 10_000n)
        expect(of(bank.code, 'USD', 'available')).toBe(
          of(customer, 'USD', 'available') + of(reserve.code, 'USD', 'reserved')
        )
        expect(of(reserve.code, 'USD', 'reserved') * 10_000n).toBe(
          of(circulation.code, 'ACUSD', 'circulation')
        )
        for (const net of book.netByAsset().values()) expect(net).toBe(0n)
      })
    )
  })
})
