import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { watchListLabel } from '~domain/compliance/hold-details'
import { HOLD_REASONS, PROVIDER_REVIEW_REASONS } from '~domain/compliance/holds'

import { screeningProvider } from './index'
import {
  mockScreeningFinding,
  screeningMagicAmounts,
  screeningMagicAmountsFor,
  screeningMagicAmountsSixDecimals,
  WATCHED_COUNTERPARTIES,
  watchedCounterparty,
} from './mock'

const bank = (reference: string) =>
  ({ kind: 'bank_account', reference }) as const
const address = (reference: string) =>
  ({ kind: 'chain_address', reference }) as const

const finding = (
  amount: bigint,
  counterparty: ReturnType<typeof bank | typeof address> | null = bank(
    '9900004321'
  ),
  asset: 'USD' | 'ACUSD' = 'USD'
) => mockScreeningFinding({ asset, amount, counterparty })

describe('the handle', () => {
  it('is the screening kind, with the mock as its only adapter', () => {
    expect(screeningProvider.kind).toBe('screening')
    expect(screeningProvider.adapters).toEqual(['mock'])
  })
})

describe('the magic amounts', () => {
  it('ask for a review of minor units that end in 66', () => {
    for (const amount of [66n, 250_66n, 9_999_66n, 1_66n]) {
      expect(screeningMagicAmounts.outcomeOf(amount)).toBe('review')
      expect(finding(amount)).toEqual({
        outcome: 'review',
        reason: 'SCREENING_PROVIDER_REVIEW',
        details: { matched: 'magic_amount' },
      })
    }
  })

  it('clear every other amount', () => {
    for (const amount of [1n, 65n, 67n, 120_50n, 660n, 6_600n, 66_00n]) {
      expect(finding(amount)).toEqual({ outcome: 'clear' })
    }
  })

  it('also read a six-decimal amount as a person types it', () => {
    // 25.66 of the stablecoin, and 25.000066
    for (const amount of [25_660000n, 25_000066n, 660000n]) {
      expect(finding(amount, null, 'ACUSD')).toMatchObject({
        outcome: 'review',
        reason: 'SCREENING_PROVIDER_REVIEW',
      })
    }
    for (const amount of [25_000000n, 25_650000n, 25_066000n]) {
      expect(finding(amount, null, 'ACUSD')).toEqual({ outcome: 'clear' })
    }
  })

  it('do not hold whole dollars that happen to end the same way', () => {
    // 6,600.00 dollars is 660000 cents: only the six-decimal table has
    // that ending
    expect(finding(6_600_00n)).toEqual({ outcome: 'clear' })
    expect(screeningMagicAmountsFor(2)).toBe(screeningMagicAmounts)
    expect(screeningMagicAmountsFor(6)).toBe(screeningMagicAmountsSixDecimals)
  })
})

describe('the watch list', () => {
  it('is short, made up, and has both kinds of counterparty', () => {
    expect(WATCHED_COUNTERPARTIES.length).toBeGreaterThanOrEqual(2)
    expect(WATCHED_COUNTERPARTIES.length).toBeLessThanOrEqual(6)
    expect(new Set(WATCHED_COUNTERPARTIES.map((entry) => entry.kind))).toEqual(
      new Set(['bank_account', 'chain_address'])
    )
    const references = WATCHED_COUNTERPARTIES.map((entry) => entry.reference)
    expect(new Set(references).size).toBe(references.length)
    // A kind the page of a hold has words for
    for (const { list } of WATCHED_COUNTERPARTIES) {
      expect(watchListLabel(list)).not.toBeNull()
    }
  })

  it.each(WATCHED_COUNTERPARTIES)(
    'asks for a review of $kind $reference',
    (entry) => {
      expect(
        mockScreeningFinding({
          asset: 'USD',
          amount: 120_50n,
          counterparty: { kind: entry.kind, reference: entry.reference },
        })
      ).toEqual({
        outcome: 'review',
        reason: 'SCREENING_COUNTERPARTY_WATCHED',
        details: {
          matched: 'counterparty',
          listedAs: entry.listedAs,
          list: entry.list,
        },
      })
    }
  )

  it('matches without regard to case or to spaces around it', () => {
    expect(
      watchedCounterparty(
        address('  0xBAD0000000000000000000000000000000000002 ')
      )
    ).toMatchObject({ listedAs: 'Example Mixer' })
  })

  it('does not match another kind, a part of a reference, or nobody', () => {
    expect(watchedCounterparty(address('9900000001'))).toBeNull()
    expect(watchedCounterparty(bank('99000000011'))).toBeNull()
    expect(watchedCounterparty(bank('990000000'))).toBeNull()
    expect(watchedCounterparty(null)).toBeNull()
    expect(finding(120_50n, null)).toEqual({ outcome: 'clear' })
  })

  it('is the reason when a magic amount applies as well', () => {
    expect(finding(250_66n, bank('9900000001'))).toMatchObject({
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
    })
  })
})

describe('what the mock can answer', () => {
  it('is deterministic', () => {
    for (const amount of [120_50n, 250_66n]) {
      expect(finding(amount)).toEqual(finding(amount))
    }
  })

  it('gives only the reasons a provider can give', () => {
    const reasons = [
      finding(250_66n),
      finding(120_50n, bank('9900000001')),
    ].map((found) => (found.outcome === 'review' ? found.reason : null))
    for (const reason of reasons) {
      expect(PROVIDER_REVIEW_REASONS).toContain(reason)
      expect(HOLD_REASONS).toContain(reason)
    }
  })
})

describe('docs/providers/screening.md', () => {
  const doc = readFileSync(
    new URL('../../../../docs/providers/screening.md', import.meta.url),
    'utf8'
  )
  // The rows of the one table that lists what the mock holds
  const rows = doc
    .split('\n')
    .filter(
      (line) =>
        line.startsWith('|') &&
        line.includes('`review`') &&
        line.includes('`SCREENING_')
    )

  it('lists every magic ending in its table', () => {
    const endings = screeningMagicAmountsSixDecimals.rules.map(
      (rule) => rule.endsWith
    )
    expect(endings).toEqual(['66', '660000'])
    for (const ending of endings) {
      expect(
        rows.some((row) => row.includes(`end in \`${ending}\``)),
        ending
      ).toBe(true)
    }
  })

  it('lists every watched counterparty in the same table, and no other', () => {
    for (const { reference } of WATCHED_COUNTERPARTIES) {
      expect(
        rows.some(
          (row) =>
            row.includes(`\`${reference}\``) &&
            row.includes('SCREENING_COUNTERPARTY_WATCHED')
        ),
        reference
      ).toBe(true)
    }
    const watchedRows = rows.filter((row) =>
      row.includes('SCREENING_COUNTERPARTY_WATCHED')
    )
    expect(watchedRows).toHaveLength(WATCHED_COUNTERPARTIES.length)
    expect(rows).toHaveLength(
      WATCHED_COUNTERPARTIES.length +
        screeningMagicAmountsSixDecimals.rules.length
    )
  })
})
