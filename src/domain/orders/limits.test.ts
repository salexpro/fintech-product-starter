import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { INSTRUMENTS } from '../money/assets'
import { notional } from '../money/notional'
import {
  buyLockFor,
  checkOrderSize,
  isLimitPriceInRange,
  LIMIT_ORDER_LIFETIME_MS,
  MARKET_BUFFER_BPS,
  MARKET_ORDER_LIFETIME_MS,
  MAX_LIMIT_PRICE,
  MAX_ORDER_QUANTITY,
  MIN_ORDER_QUANTITY,
  orderEndsAt,
  orderNotional,
  ORDER_POLLING_MAX_AGE_MS,
  worstPriceFor,
} from './limits'
import { orderPollDelayMs } from './polling'

const quantities = fc.bigInt({
  min: MIN_ORDER_QUANTITY,
  max: MAX_ORDER_QUANTITY,
})
const prices = fc.bigInt({ min: 1n, max: MAX_LIMIT_PRICE })

describe('checkOrderSize', () => {
  it('takes from a hundredth of a share to a thousand shares', () => {
    expect(MIN_ORDER_QUANTITY).toBe(10_000n)
    expect(MAX_ORDER_QUANTITY).toBe(1_000_000_000n)
    expect(checkOrderSize(MIN_ORDER_QUANTITY)).toBe('ok')
    expect(checkOrderSize(MAX_ORDER_QUANTITY)).toBe('ok')
    expect(checkOrderSize(1_500_000n)).toBe('ok')
  })

  it('refuses one unit under and one unit over', () => {
    expect(checkOrderSize(MIN_ORDER_QUANTITY - 1n)).toBe('below_minimum')
    expect(checkOrderSize(0n)).toBe('below_minimum')
    expect(checkOrderSize(-5n)).toBe('below_minimum')
    expect(checkOrderSize(MAX_ORDER_QUANTITY + 1n)).toBe('above_maximum')
  })
})

describe('isLimitPriceInRange', () => {
  it('takes a price above zero, up to a million dollars a share', () => {
    expect(isLimitPriceInRange(1n)).toBe(true)
    expect(isLimitPriceInRange(MAX_LIMIT_PRICE)).toBe(true)
    expect(isLimitPriceInRange(0n)).toBe(false)
    expect(isLimitPriceInRange(-1n)).toBe(false)
    expect(isLimitPriceInRange(MAX_LIMIT_PRICE + 1n)).toBe(false)
  })
})

describe('worstPriceFor', () => {
  it('is the limit of a limit order, whatever the quote', () => {
    for (const side of ['buy', 'sell'] as const) {
      expect(
        worstPriceFor({
          side,
          type: 'limit',
          quotePrice: 1_000_000n,
          limitPrice: 950_000n,
        })
      ).toBe(950_000n)
    }
  })

  it('refuses a limit order without a price', () => {
    expect(() =>
      worstPriceFor({
        side: 'buy',
        type: 'limit',
        quotePrice: 1_000_000n,
        limitPrice: null,
      })
    ).toThrow(RangeError)
  })

  it('moves the quote two percent against a market order', () => {
    expect(MARKET_BUFFER_BPS).toBe(200n)
    const quote = {
      type: 'market',
      quotePrice: 1_000_000n,
      limitPrice: null,
    } as const
    expect(worstPriceFor({ side: 'buy', ...quote })).toBe(1_020_000n)
    expect(worstPriceFor({ side: 'sell', ...quote })).toBe(980_000n)
  })

  it('rounds the buffer away from the quote, so it is never less than stated', () => {
    // Two percent of 0.0033 is 0.000066: one whole price unit
    const quote = { type: 'market', quotePrice: 33n, limitPrice: null } as const
    expect(worstPriceFor({ side: 'buy', ...quote })).toBe(34n)
    expect(worstPriceFor({ side: 'sell', ...quote })).toBe(32n)
  })

  it('never gives a price of zero or less', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('buy' as const, 'sell' as const),
        prices,
        (side, quotePrice) => {
          const worst = worstPriceFor({
            side,
            type: 'market',
            quotePrice,
            limitPrice: null,
          })
          expect(worst > 0n).toBe(true)
          if (side === 'buy') expect(worst > quotePrice).toBe(true)
          else expect(worst <= quotePrice).toBe(true)
        }
      )
    )
    expect(
      worstPriceFor({
        side: 'sell',
        type: 'market',
        quotePrice: 1n,
        limitPrice: null,
      })
    ).toBe(1n)
  })

  it('refuses a quote that is not a price', () => {
    expect(() =>
      worstPriceFor({
        side: 'buy',
        type: 'market',
        quotePrice: 0n,
        limitPrice: null,
      })
    ).toThrow(RangeError)
  })
})

describe('buyLockFor', () => {
  it('is what the order costs at the price, rounded up to a cent', () => {
    // 1.5 shares at 123.4567 is 185.18505
    expect(
      buyLockFor({ symbol: 'ACME', quantity: 1_500_000n, price: 1_234_567n })
    ).toBe(18_519n)
  })

  it('covers a fill at any price up to the worst one', () => {
    fc.assert(
      fc.property(quantities, prices, prices, (quantity, a, b) => {
        const worst = a > b ? a : b
        const fill = a > b ? b : a
        const lock = buyLockFor({ symbol: 'NOVA', quantity, price: worst })
        const cost = notional({
          instrument: INSTRUMENTS.NOVA,
          side: 'buy',
          quantity,
          price: fill,
        })
        expect(cost <= lock).toBe(true)
      })
    )
  })

  it('covers a fill in two parts, each rounded up, at the worst price or better', () => {
    fc.assert(
      fc.property(quantities, prices, (quantity, price) => {
        const lock = buyLockFor({ symbol: 'ORBT', quantity, price })
        const half = quantity / 2n
        const parts = [half, quantity - half].map((part) =>
          orderNotional('buy', { symbol: 'ORBT', quantity: part, price })
        )
        // Each part can round up by under a cent, so two parts can cost
        // one cent more than the whole
        expect(parts[0] + parts[1] <= lock + 1n).toBe(true)
      })
    )
  })
})

describe('orderNotional', () => {
  it('rounds a buy up and a sell down', () => {
    const input = {
      symbol: 'ACME',
      quantity: 333_333n,
      price: 1_000_001n,
    } as const
    // 0.333333 shares at 100.0001 is 33.33336...
    expect(orderNotional('buy', input)).toBe(3_334n)
    expect(orderNotional('sell', input)).toBe(3_333n)
  })

  it('pays at least a cent for the smallest sell at any simulated price', () => {
    // The lowest anchor is 18.73, and half of the smallest order can
    // fill alone
    expect(
      orderNotional('sell', {
        symbol: 'ORBT',
        quantity: MIN_ORDER_QUANTITY / 2n,
        price: 170_000n,
      })
    ).toBeGreaterThan(0n)
  })
})

describe('the life of a limit order', () => {
  it('is one day', () => {
    expect(LIMIT_ORDER_LIFETIME_MS).toBe(86_400_000)
  })
})

describe('the end of an order', () => {
  const placedAt = new Date('2026-03-02T14:00:00.000Z')

  it('is 15 minutes after it was placed for a market order', () => {
    expect(MARKET_ORDER_LIFETIME_MS).toBe(15 * 60 * 1000)
    expect(
      orderEndsAt({ type: 'market', createdAt: placedAt, expiresAt: null })
    ).toEqual(new Date('2026-03-02T14:15:00.000Z'))
  })

  it('is its expiry for a limit order', () => {
    const expiresAt = new Date(placedAt.getTime() + LIMIT_ORDER_LIFETIME_MS)
    expect(
      orderEndsAt({ type: 'limit', createdAt: placedAt, expiresAt })
    ).toEqual(expiresAt)
    expect(() =>
      orderEndsAt({ type: 'limit', createdAt: placedAt, expiresAt: null })
    ).toThrow(RangeError)
  })

  it('comes well before polling stops', () => {
    expect(ORDER_POLLING_MAX_AGE_MS).toBe(2 * 24 * 60 * 60 * 1000)
    // A day past the end of the longest order, for its last answers
    expect(ORDER_POLLING_MAX_AGE_MS).toBeGreaterThanOrEqual(
      LIMIT_ORDER_LIFETIME_MS + 24 * 60 * 60 * 1000
    )
    expect(ORDER_POLLING_MAX_AGE_MS).toBeGreaterThan(MARKET_ORDER_LIFETIME_MS)
  })
})

describe('orderPollDelayMs', () => {
  it('asks quickly at first, then once a minute', () => {
    expect([1, 2, 3, 4, 5].map(orderPollDelayMs)).toEqual([
      2_000, 2_000, 3_000, 5_000, 8_000,
    ])
    expect(orderPollDelayMs(10)).toBe(60_000)
    expect(orderPollDelayMs(11)).toBe(60_000)
    expect(orderPollDelayMs(5_000)).toBe(60_000)
  })

  it('never waits less than before', () => {
    for (let attempt = 1; attempt < 30; attempt += 1) {
      expect(orderPollDelayMs(attempt + 1)).toBeGreaterThanOrEqual(
        orderPollDelayMs(attempt)
      )
    }
  })

  it('refuses an attempt that is not a count', () => {
    for (const attempt of [0, -1, 1.5, Number.NaN]) {
      expect(() => orderPollDelayMs(attempt)).toThrow(RangeError)
    }
  })
})
