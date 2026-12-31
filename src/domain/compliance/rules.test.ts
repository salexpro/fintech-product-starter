import { describe, expect, it } from 'vitest'

import { ASSET_CODES, ASSETS } from '../money/assets'
import { parseDecimal } from '../money/decimal'
import { checkTransferAmount } from '../transfers/limits'
import { HOLD_REASONS } from './holds'
import { houseRuleFor, reviewLimitFor, SCREENING_REVIEW_LIMITS } from './rules'
import type { ScreeningRequest } from './screening'

const request = (patch: Partial<ScreeningRequest> = {}): ScreeningRequest => ({
  subject: { type: 'transfer', id: 'tr_1' },
  customerId: 'cust_1',
  direction: 'out',
  asset: 'USD',
  amount: 120_50n,
  counterparty: { kind: 'bank_account', reference: '9900000009' },
  ...patch,
})

describe('the review limits', () => {
  it('are five thousand dollars, and the same count of the stablecoin', () => {
    expect(SCREENING_REVIEW_LIMITS).toEqual({
      USD: 5_000_00n,
      ACUSD: 5_000_000000n,
    })
    expect(SCREENING_REVIEW_LIMITS.USD).toBe(
      parseDecimal('5000.00', ASSETS.USD.scale)
    )
    expect(SCREENING_REVIEW_LIMITS.ACUSD).toBe(
      parseDecimal('5000.000000', ASSETS.ACUSD.scale)
    )
  })

  it('are under the largest withdrawal, or they would hold nothing', () => {
    for (const asset of ['USD', 'ACUSD'] as const) {
      expect(
        checkTransferAmount(
          'withdrawal',
          asset,
          SCREENING_REVIEW_LIMITS[asset] + 1n
        )
      ).toMatchObject({ ok: true })
    }
  })

  it('are bigint minor units, never a float', () => {
    for (const limit of Object.values(SCREENING_REVIEW_LIMITS)) {
      expect(typeof limit).toBe('bigint')
      expect(limit > 0n).toBe(true)
    }
  })

  it('give an asset without one no limit', () => {
    expect(reviewLimitFor('USD')).toBe(5_000_00n)
    expect(reviewLimitFor('ACUSD')).toBe(5_000_000000n)
    for (const asset of ASSET_CODES) {
      if (asset === 'USD' || asset === 'ACUSD') continue
      expect(reviewLimitFor(asset), asset).toBeNull()
    }
  })
})

describe('houseRuleFor', () => {
  it('passes an ordinary amount', () => {
    expect(houseRuleFor(request())).toBeNull()
  })

  it('passes an amount equal to the limit, and holds one unit more', () => {
    expect(houseRuleFor(request({ amount: 5_000_00n }))).toBeNull()
    expect(houseRuleFor(request({ amount: 5_000_01n }))).toEqual({
      reason: 'SCREENING_AMOUNT_LIMIT',
      details: { rule: 'review_limit', limit: '5000.00' },
    })
  })

  it('reads the limit of the asset, with every decimal of that asset', () => {
    expect(
      houseRuleFor(request({ asset: 'ACUSD', amount: 5_000_000000n }))
    ).toBeNull()
    expect(
      houseRuleFor(request({ asset: 'ACUSD', amount: 10_000_000001n }))
    ).toEqual({
      reason: 'SCREENING_AMOUNT_LIMIT',
      details: { rule: 'review_limit', limit: '5000.000000' },
    })
    // The same digits are far under the limit as stablecoin units
    expect(
      houseRuleFor(request({ asset: 'ACUSD', amount: 5_000_01n }))
    ).toBeNull()
  })

  it('holds in both directions', () => {
    for (const direction of ['in', 'out'] as const) {
      expect(
        houseRuleFor(request({ direction, amount: 25_000_00n }))?.reason
      ).toBe('SCREENING_AMOUNT_LIMIT')
    }
  })

  it('does not care who is on the other side', () => {
    expect(
      houseRuleFor(request({ counterparty: null, amount: 25_000_00n }))?.reason
    ).toBe('SCREENING_AMOUNT_LIMIT')
  })

  it('has no limit for shares', () => {
    expect(
      houseRuleFor(request({ asset: 'NOVA', amount: 10n ** 30n }))
    ).toBeNull()
  })

  it('stays exact far past what a float holds', () => {
    expect(
      houseRuleFor(request({ amount: 90_071_992_547_409_930_01n }))?.reason
    ).toBe('SCREENING_AMOUNT_LIMIT')
  })

  it('answers with a reason the holds know, and details JSON can hold', () => {
    const hit = houseRuleFor(request({ amount: 25_000_00n }))
    expect(HOLD_REASONS).toContain(hit?.reason)
    expect(JSON.parse(JSON.stringify(hit?.details))).toEqual(hit?.details)
  })
})
