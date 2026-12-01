import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { InstrumentSymbol } from '../money/assets'
import { divide } from '../money/decimal'
import { fillAmountFor, fillsNotional, type PricedFill } from './fills'
import { buyLockFor, MAX_LIMIT_PRICE, MAX_ORDER_QUANTITY } from './limits'
import type { OrderSide } from './order'

const SHARE = 1_000_000n

/** The cents each fill moves, in turn, as the order flow asks. */
function amountsOf(
  side: OrderSide,
  fills: PricedFill[],
  symbol: InstrumentSymbol = 'ACME'
): bigint[] {
  const amounts: bigint[] = []
  let recorded = 0n
  for (let index = 0; index < fills.length; index += 1) {
    const amount = fillAmountFor({
      side,
      symbol,
      fills: fills.slice(0, index + 1),
      recorded,
    })
    amounts.push(amount)
    recorded += amount
  }
  return amounts
}

const sum = (amounts: bigint[]) => amounts.reduce((a, b) => a + b, 0n)

describe('fillAmountFor', () => {
  it('fits a buy of 2 at $10.0001 filled as 1 and 1 within its lock of $20.01', () => {
    const price = 10_0001n
    const lock = buyLockFor({ symbol: 'ACME', quantity: 2n * SHARE, price })
    expect(lock).toBe(20_01n)
    const fills = [
      { quantity: SHARE, price },
      { quantity: SHARE, price },
    ]
    // Rounded on its own, each would cost $10.01: $20.02 in all
    expect(amountsOf('buy', fills)).toEqual([10_01n, 10_00n])
  })

  it('fits a buy of 1 at $10.01 filled as two halves within its lock of $10.01', () => {
    const price = 10_0100n
    expect(buyLockFor({ symbol: 'ACME', quantity: SHARE, price })).toBe(10_01n)
    const half = { quantity: SHARE / 2n, price }
    expect(amountsOf('buy', [half, half])).toEqual([5_01n, 5_00n])
  })

  it('records a sell fill worth less than a cent as zero cents', () => {
    // A millionth of a share at $1.0000 is worth a ten thousandth of a cent
    expect(amountsOf('sell', [{ quantity: 1n, price: 1_0000n }])).toEqual([0n])
  })

  it('takes one cent of rounding for an order filled in many tiny parts', () => {
    const price = 10_0001n
    const parts = Array.from({ length: 100 }, () => ({
      quantity: SHARE / 100n,
      price,
    }))
    const bought = amountsOf('buy', parts)
    // Exactly the lock, where a cent a part would have cost $11.00
    expect(sum(bought)).toBe(
      buyLockFor({ symbol: 'ACME', quantity: SHARE, price })
    )
    expect(sum(bought)).toBe(10_01n)

    const sold = amountsOf('sell', parts)
    // 10.0001 rounded down once, where each part rounded down would pay $10.00
    expect(sum(sold)).toBe(10_00n)
    expect(sold.every((amount) => amount >= 0n)).toBe(true)
  })

  it('refuses fills that recorded more than they come to', () => {
    expect(() =>
      fillAmountFor({
        side: 'buy',
        symbol: 'ACME',
        fills: [{ quantity: SHARE, price: 10_0000n }],
        recorded: 10_01n,
      })
    ).toThrow(RangeError)
  })
})

describe('the fills of any order', () => {
  // An order, the worst price it may fill at, and how it is split: each
  // part a share of the quantity at a price no worse than the worst
  const orders = fc
    .record({
      quantity: fc.bigInt({ min: 1n, max: MAX_ORDER_QUANTITY }),
      worst: fc.bigInt({ min: 1n, max: MAX_LIMIT_PRICE }),
      parts: fc.array(
        fc.record({
          weight: fc.integer({ min: 1, max: 1_000 }),
          // How far from the worst price, in parts per thousand
          better: fc.integer({ min: 0, max: 1_000 }),
        }),
        { minLength: 1, maxLength: 40 }
      ),
      symbol: fc.constantFrom<InstrumentSymbol>('ACME', 'NOVA', 'ORBT'),
    })
    .map(({ quantity, worst, parts, symbol }) => {
      const weights = BigInt(parts.reduce((total, p) => total + p.weight, 0))
      let left = quantity
      const fills: { quantity: bigint; better: bigint }[] = []
      parts.forEach((part, index) => {
        const share =
          index === parts.length - 1
            ? left
            : (quantity * BigInt(part.weight)) / weights
        if (share > 0n && share <= left) {
          fills.push({ quantity: share, better: BigInt(part.better) })
          left -= share
        }
      })
      return { quantity, worst, fills, symbol }
    })
    .filter(({ fills }) => fills.length > 0)

  it('never costs a buy more than its lock', () => {
    fc.assert(
      fc.property(orders, ({ quantity, worst, fills, symbol }) => {
        const priced = fills.map((fill) => ({
          quantity: fill.quantity,
          // At the worst price or below it, never under one unit
          price: worst - (worst * fill.better) / 1_000n || 1n,
        }))
        const filled = priced.reduce((total, f) => total + f.quantity, 0n)
        const amounts = amountsOf('buy', priced, symbol)
        expect(amounts.every((amount) => amount >= 0n)).toBe(true)
        expect(sum(amounts)).toBe(fillsNotional('buy', symbol, priced))
        expect(sum(amounts)).toBeLessThanOrEqual(
          buyLockFor({ symbol, quantity: filled, price: worst })
        )
        expect(filled).toBeLessThanOrEqual(quantity)
      })
    )
  })

  it('never pays a sell less than its total rounded down once', () => {
    fc.assert(
      fc.property(orders, ({ worst, fills, symbol }) => {
        const priced = fills.map((fill) => ({
          quantity: fill.quantity,
          // At the worst price or above it
          price: worst + (worst * fill.better) / 1_000n,
        }))
        const exact = priced.reduce(
          (total, f) => total + f.quantity * f.price,
          0n
        )
        // Shares have six decimals and prices four: cents are 10^8 below
        const floor = divide(exact, 10n ** 8n, 'down')
        const amounts = amountsOf('sell', priced, symbol)
        expect(amounts.every((amount) => amount >= 0n)).toBe(true)
        expect(sum(amounts)).toBe(floor)
      })
    )
  })
})
