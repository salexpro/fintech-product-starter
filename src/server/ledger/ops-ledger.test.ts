import { describe, expect, it } from 'vitest'

import { HEALTH_LIST_LIMIT, healthSummary } from './ops-ledger'

// The sentence the ledger check answers with. No database here: what
// health() finds is tested in ledger.integration.test.ts.

const none = { assetImbalances: 0, unbalancedJournals: 0, balanceMismatches: 0 }

describe('healthSummary', () => {
  it('says the ledger balances when every list is empty', () => {
    expect(healthSummary(none)).toBe(
      'The ledger balances, and every cached balance agrees with its entries.'
    )
  })

  it('counts each list that is not empty, in one sentence', () => {
    expect(
      healthSummary({
        assetImbalances: 1,
        unbalancedJournals: 2,
        balanceMismatches: 1,
      })
    ).toBe(
      'The ledger does not agree with itself: 1 asset does not balance, 2 journals do not balance and 1 cached balance disagrees with the entries. Something wrote to the ledger tables without posting a journal. Find it before anything else.'
    )
  })

  it('says "at least" for a list that health() stopped at its limit', () => {
    expect(HEALTH_LIST_LIMIT).toBe(100)
    const full = healthSummary({
      ...none,
      unbalancedJournals: HEALTH_LIST_LIMIT,
      balanceMismatches: HEALTH_LIST_LIMIT,
    })
    expect(full).toContain('at least 100 journals do not balance')
    expect(full).toContain(
      'at least 100 cached balances disagree with the entries'
    )
    expect(
      healthSummary({ ...none, balanceMismatches: HEALTH_LIST_LIMIT - 1 })
    ).toContain(': 99 cached balances disagree')
  })

  it('counts every asset, which health() does not cap', () => {
    expect(healthSummary({ ...none, assetImbalances: 100 })).toContain(
      ': 100 assets do not balance'
    )
  })
})
