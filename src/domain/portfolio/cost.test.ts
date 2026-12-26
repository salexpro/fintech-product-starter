import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { costOf, type CostFill } from './index'

// Quantities in millionths of a share, amounts in cents, prices with four
// decimals
const SHARE = 1_000_000n

const buy = (quantity: bigint, amount: bigint): CostFill => ({
  side: 'buy',
  quantity,
  amount,
})
/** What it was sold for does not count, so it is a number nobody expects. */
const sell = (quantity: bigint): CostFill => ({
  side: 'sell',
  quantity,
  amount: 777_77n,
})
const heldAfter = (fills: readonly CostFill[]) =>
  fills.reduce(
    (sum, { side, quantity }) => sum + (side === 'buy' ? quantity : -quantity),
    0n
  )
const costAfter = (...fills: CostFill[]) => costOf(heldAfter(fills), fills)

describe('what shares have cost', () => {
  it('is the count somebody would make on paper', () => {
    // 10 at $100.00, and 5 more at $130.00: $1,650.00 for 15
    const two = [buy(10n * SHARE, 1_000_00n), buy(5n * SHARE, 650_00n)]
    expect(costAfter(...two)).toEqual({
      total: 1_650_00n,
      averagePrice: 110_0000n,
    })
    // 6 are sold. The 9 that are left are $110.00 each, as before
    const sold = [...two, sell(6n * SHARE)]
    expect(costAfter(...sold)).toEqual({
      total: 990_00n,
      averagePrice: 110_0000n,
    })
    // 3 more for $450.03: $1,440.03 for 12
    const more = [...sold, buy(3n * SHARE, 450_03n)]
    expect(costAfter(...more)).toEqual({
      total: 1_440_03n,
      averagePrice: 120_0025n,
    })
    // All are sold, and the next one starts again
    const gone = [...more, sell(12n * SHARE)]
    expect(costAfter(...gone)).toBeNull()
    expect(costAfter(...gone, buy(SHARE, 90_00n))).toEqual({
      total: 90_00n,
      averagePrice: 90_0000n,
    })
  })

  it('rounds to the nearest, and only at the end', () => {
    // 3 for $100.00 are $33.3333 each. Two of them were $66.67, and one
    // $33.33: a part of a cent that was dropped before does not come back
    const three = buy(3n * SHARE, 100_00n)
    expect(costAfter(three, sell(SHARE))).toEqual({
      total: 66_67n,
      averagePrice: 33_3333n,
    })
    expect(costAfter(three, sell(SHARE), sell(SHARE))).toEqual({
      total: 33_33n,
      averagePrice: 33_3333n,
    })
    // Half a cent goes up
    expect(costAfter(buy(2n * SHARE, 1_01n), sell(SHARE))?.total).toBe(51n)
  })

  it('has the cent a small buy was rounded up to', () => {
    // 0.01 shares at $128.4013 are $1.284013, and $1.29 was paid
    expect(costAfter(buy(10_000n, 1_29n))).toEqual({
      total: 1_29n,
      averagePrice: 129_0000n,
    })
  })

  it('is nothing to speak of for what is left of a share', () => {
    const dust = [buy(SHARE + 1n, 128_41n), sell(SHARE)]
    expect(costAfter(...dust)).toEqual({ total: 0n, averagePrice: 128_4099n })
  })

  it('is not known when the fills do not come to what is owned', () => {
    expect(costOf(2n * SHARE, [buy(SHARE, 100_00n)])).toBeNull()
    expect(costOf(SHARE, [])).toBeNull()
    expect(costOf(SHARE, [sell(SHARE), buy(2n * SHARE, 1_00n)])).toBeNull()
    expect(costOf(0n, [])).toBeNull()
  })
})

describe('what shares have cost, over any fills', () => {
  /** Buys and sales, where a sale takes a part of what is there or all. */
  const anyFills = fc
    .array(
      fc.record({
        quantity: fc.bigInt({ min: 1n, max: 1_000n * SHARE }),
        amount: fc.bigInt({ min: 0n, max: 9_000_000_00n }),
        sells: fc.constantFrom(0n, 0n, 1n, 250n, 333n, 999n, 1_000n),
      }),
      { minLength: 1, maxLength: 30 }
    )
    .map((steps) => {
      let held = 0n
      return steps.map(({ quantity, amount, sells }) => {
        const sold = (held * sells) / 1_000n
        held += sold > 0n ? -sold : quantity
        return sold > 0n ? sell(sold) : buy(quantity, amount)
      })
    })

  /** The same with fractions, which never round. Slow, and simple to read. */
  function byHand(fills: readonly CostFill[]) {
    let held = 0n
    let cost = { over: 0n, under: 1n }
    for (const { side, quantity, amount } of fills) {
      if (side === 'buy') {
        held += quantity
        cost = { over: cost.over + amount * cost.under, under: cost.under }
      } else {
        const left = held - quantity
        cost = { over: cost.over * left, under: cost.under * held }
        held = left
        if (left === 0n) cost = { over: 0n, under: 1n }
      }
    }
    return { held, cost }
  }

  /** Whether it is the whole number next to a fraction. */
  function isNearest(whole: bigint, over: bigint, under: bigint) {
    const off = whole * under - over
    // A tie may fall to either side for a billionth
    const room = under / 1_000_000_000n
    return 2n * (off < 0n ? -off : off) <= under + room
  }

  it('is the count by hand, to the nearest cent', () => {
    fc.assert(
      fc.property(anyFills, (fills) => {
        const { held, cost } = byHand(fills)
        const found = costOf(held, fills)
        if (held === 0n) {
          expect(found).toBeNull()
          return
        }
        expect(isNearest(found!.total, cost.over, cost.under)).toBe(true)
        expect(
          isNearest(
            found!.averagePrice,
            cost.over * 100n * SHARE,
            cost.under * held
          )
        ).toBe(true)
      }),
      { numRuns: 500 }
    )
  })

  it('has the same average after a sale as before it', () => {
    fc.assert(
      fc.property(
        anyFills,
        fc.bigInt({ min: 1n, max: SHARE }),
        (fills, sold) => {
          const held = heldAfter(fills)
          fc.pre(held > sold)
          expect(costAfter(...fills, sell(sold))?.averagePrice).toBe(
            costAfter(...fills)?.averagePrice
          )
        }
      )
    )
  })

  it('knows nothing of what came before the position was zero', () => {
    fc.assert(
      fc.property(anyFills, anyFills, (before, after) => {
        const all = heldAfter(before)
        const emptied = all === 0n ? before : [...before, sell(all)]
        expect(costAfter(...emptied, ...after)).toEqual(costAfter(...after))
      })
    )
  })
})
