import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { AssetCode } from '../money/assets'
import {
  moneyMoved,
  notRecordedYet,
  positionsOf,
  totalsOver,
  valueInCents,
  type OwnedChange,
} from './index'

// Dollars in cents, ACUSD and shares with six decimals, prices with four
const SHARE = 1_000_000n
const day = (n: number) => new Date(Date.UTC(2026, 2, n))

describe('valueInCents', () => {
  it('counts dollars as they are and the stablecoin at a dollar each', () => {
    expect(valueInCents('USD', 1_234_56n, null)).toBe(1_234_56n)
    expect(valueInCents('ACUSD', 25_500000n, null)).toBe(25_50n)
    // Less than a cent is not a cent
    expect(valueInCents('ACUSD', 25_509999n, null)).toBe(25_50n)
  })

  it('counts shares at what selling them would pay, the cent below', () => {
    // 2 at $127.2552 is $254.5104
    expect(valueInCents('ACME', 2n * SHARE, 1_272_552n)).toBe(254_51n)
    // A third of a share at $18.7300 is $6.243327
    expect(valueInCents('ORBT', 333_333n, 187_300n)).toBe(6_24n)
  })

  it('needs a price for a share', () => {
    expect(() => valueInCents('ACME', SHARE, null)).toThrow(RangeError)
  })
})

describe('positionsOf', () => {
  it('counts what is free, set aside and being delivered, and not a deposit on its way', () => {
    expect(
      // In the order the ledger gives them: by code
      positionsOf([
        { asset: 'ACUSD', bucket: 'available', amount: 2_000_000000n },
        { asset: 'ACUSD', bucket: 'due', amount: 30_000000n },
        { asset: 'USD', bucket: 'available', amount: 942_74n },
        { asset: 'USD', bucket: 'locked', amount: 265_70n },
        { asset: 'USD', bucket: 'pending', amount: 20_00n },
      ])
    ).toEqual([
      {
        asset: 'USD',
        available: 942_74n,
        locked: 265_70n,
        due: 0n,
        pending: 20_00n,
        owned: 1_208_44n,
      },
      {
        asset: 'ACUSD',
        available: 2_000_000000n,
        locked: 0n,
        due: 30_000000n,
        pending: 0n,
        owned: 2_030_000000n,
      },
    ])
  })
})

describe('totalsOver', () => {
  it('is what counting by hand gives', () => {
    // Day 1: $1,000.00 arrives.
    // Day 3: 2 ACME bought for $250.00.
    // Day 5: $100.00 leaves.
    const changes: OwnedChange[] = [
      { at: day(1), asset: 'USD', amount: 1_000_00n, isExternal: true },
      { at: day(3), asset: 'USD', amount: -250_00n, isExternal: false },
      { at: day(3), asset: 'ACME', amount: 2n * SHARE, isExternal: false },
      { at: day(5), asset: 'USD', amount: -100_00n, isExternal: true },
    ]
    // One ACME on days 1 to 6
    const prices = [
      1_200_000n,
      1_220_000n,
      1_250_000n,
      1_300_000n,
      1_280_000n,
      1_310_050n,
    ]
    const owned = new Map<AssetCode, bigint>([
      ['USD', 650_00n],
      ['ACME', 2n * SHARE],
    ])
    const totals = totalsOver({
      moments: [1, 2, 3, 4, 5, 6].map(day),
      owned,
      changes,
      priceAt: (_, index) => prices[index],
    })
    expect(totals.map(({ total }) => total)).toEqual([
      1_000_00n, // dollars only
      1_000_00n,
      1_000_00n, // 750.00 and 2 at 125.00
      1_010_00n, // 750.00 and 2 at 130.00
      906_00n, // 650.00 and 2 at 128.00
      912_01n, // 650.00 and 2 at 131.0050
    ])
    expect(totals.map(({ at }) => at)).toEqual([1, 2, 3, 4, 5, 6].map(day))
    expect(moneyMoved({ owned, changes })).toEqual({
      moneyIn: 1_000_00n,
      moneyOut: 100_00n,
    })
  })

  it('counts a change at the very moment as made', () => {
    const changes: OwnedChange[] = [
      { at: day(2), asset: 'USD', amount: 5_00n, isExternal: true },
    ]
    const [before, then] = totalsOver({
      moments: [day(1), day(2)],
      owned: new Map([['USD', 5_00n]]),
      changes,
      priceAt: () => 0n,
    })
    expect([before.total, then.total]).toEqual([0n, 5_00n])
  })

  it('is never less than nothing, when money is dated after what it bought', () => {
    // The shares are from day 2 and the deposit that paid for them, whose
    // step was lost and ran again, from day 3
    const changes: OwnedChange[] = [
      { at: day(3), asset: 'USD', amount: 5_00n, isExternal: true },
      { at: day(2), asset: 'USD', amount: -5_00n, isExternal: false },
      { at: day(2), asset: 'ACME', amount: 1_000000n, isExternal: false },
    ]
    const totals = totalsOver({
      moments: [day(1), day(2), day(3)],
      owned: new Map([['ACME', 1_000000n]]),
      changes,
      // The shares are worth a cent less than they cost
      priceAt: () => 4_9900n,
    })
    expect(totals.map(({ total }) => total)).toEqual([0n, 0n, 4_99n])
  })

  it('does not dip or jump when dollars become ACUSD', () => {
    const changes: OwnedChange[] = [
      { at: day(1), asset: 'USD', amount: 80_00n, isExternal: true },
      { at: day(2), asset: 'USD', amount: -30_00n, isExternal: false },
      { at: day(2), asset: 'ACUSD', amount: 30_000000n, isExternal: false },
    ]
    const owned = new Map<AssetCode, bigint>([
      ['USD', 50_00n],
      ['ACUSD', 30_000000n],
    ])
    const totals = totalsOver({
      moments: [day(1), day(2), day(3)],
      owned,
      changes,
      priceAt: () => 0n,
    })
    expect(totals.map(({ total }) => total)).toEqual([80_00n, 80_00n, 80_00n])
    expect(moneyMoved({ owned, changes })).toEqual({
      moneyIn: 80_00n,
      moneyOut: 0n,
    })
  })

  it('gives the same as adding the changes up from the start, for any history', () => {
    const change = fc.record({
      at: fc.integer({ min: 1, max: 28 }).map(day),
      asset: fc.constantFrom<AssetCode>('USD', 'ACUSD', 'ACME', 'ORBT'),
      amount: fc.bigInt({ min: 1n, max: 9_000_000_000n }),
      isExternal: fc.boolean(),
    })
    const priceAt = (symbol: string, index: number) =>
      BigInt(symbol.charCodeAt(0) * 1_000 + index * 777)
    fc.assert(
      fc.property(fc.array(change, { maxLength: 40 }), (changes) => {
        const moments = [3, 9, 15, 21, 28].map(day)
        // Forwards: what had come in by each moment
        const forwards = moments.map((moment, index) => {
          let total = 0n
          for (const asset of ['USD', 'ACUSD', 'ACME', 'ORBT'] as const) {
            const amount = changes
              .filter((one) => one.asset === asset && one.at <= moment)
              .reduce((sum, one) => sum + one.amount, 0n)
            total += valueInCents(
              asset,
              amount,
              asset === 'ACME' || asset === 'ORBT'
                ? priceAt(asset, index)
                : null
            )
          }
          return total
        })
        const owned = new Map<AssetCode, bigint>()
        for (const { asset, amount } of changes) {
          owned.set(asset, (owned.get(asset) ?? 0n) + amount)
        }
        const backwards = totalsOver({ moments, owned, changes, priceAt })
        expect(backwards.map(({ total }) => total)).toEqual(forwards)
      })
    )
  })
})

describe('moneyMoved', () => {
  const sent = (n: number, amount: bigint): OwnedChange => ({
    at: day(n),
    asset: 'ACUSD',
    amount: -amount,
    isExternal: true,
  })

  it('adds up parts of a cent before it rounds them', () => {
    // 100 ACUSD, and 0.015 of it sent twice: three cents are gone
    expect(
      moneyMoved({
        owned: new Map([['ACUSD', 99_970000n]]),
        changes: [sent(2, 15000n), sent(3, 15000n)],
      })
    ).toEqual({ moneyIn: 0n, moneyOut: 3n })
  })

  it('says what left the total, which counts whole cents', () => {
    // 100.00 ACUSD is $100.00, and 99.985 is $99.98
    expect(
      moneyMoved({
        owned: new Map([['ACUSD', 99_985000n]]),
        changes: [sent(2, 15000n)],
      })
    ).toEqual({ moneyIn: 0n, moneyOut: 2n })
    // And from there 0.985 less is $99.00
    expect(
      moneyMoved({
        owned: new Map([['ACUSD', 99_000000n]]),
        changes: [sent(3, 985000n)],
      })
    ).toEqual({ moneyIn: 0n, moneyOut: 98n })
  })

  it('has both sides of a deposit that was sent back', () => {
    const arrived = { asset: 'USD', isExternal: true } as const
    expect(
      moneyMoved({
        owned: new Map([['USD', 5_00n]]),
        changes: [
          { ...arrived, at: day(2), amount: 40_00n },
          { ...arrived, at: day(4), amount: -40_00n },
        ],
      })
    ).toEqual({ moneyIn: 40_00n, moneyOut: 40_00n })
  })

  it('leaves a change of the total to the prices only where there are shares', () => {
    const change = fc.record({
      at: fc.integer({ min: 1, max: 28 }).map(day),
      asset: fc.constantFrom<AssetCode>('USD', 'ACUSD'),
      amount: fc.bigInt({ min: -90_000n, max: 9_000_000n }),
      isExternal: fc.constant(true),
    })
    const conversion = fc
      .record({
        at: fc.integer({ min: 1, max: 28 }).map(day),
        cents: fc.bigInt({ min: -900n, max: 900n }),
      })
      .map(({ at, cents }): OwnedChange[] => [
        { at, asset: 'USD', amount: -cents, isExternal: false },
        { at, asset: 'ACUSD', amount: cents * 10_000n, isExternal: false },
      ])
    fc.assert(
      fc.property(
        fc.array(change, { maxLength: 20 }),
        fc.array(conversion, { maxLength: 10 }),
        fc.bigInt({ min: 2_000_000n, max: 90_000_000n }),
        (moves, conversions, first) => {
          const changes = [...moves, ...conversions.flat()]
          const start = new Map<AssetCode, bigint>([
            ['USD', first],
            ['ACUSD', first],
          ])
          const owned = new Map(start)
          for (const { asset, amount } of changes) {
            owned.set(asset, owned.get(asset)! + amount)
          }
          const worth = (amounts: Map<AssetCode, bigint>) =>
            valueInCents('USD', amounts.get('USD')!, null) +
            valueInCents('ACUSD', amounts.get('ACUSD')!, null)
          const { moneyIn, moneyOut } = moneyMoved({ owned, changes })
          expect(worth(start) + moneyIn - moneyOut).toBe(worth(owned))
          expect(moneyIn).toBeGreaterThanOrEqual(0n)
          expect(moneyOut).toBeGreaterThanOrEqual(0n)
        }
      )
    )
  })
})

describe('notRecordedYet', () => {
  const now = day(9)
  const amounts = (...of: [AssetCode, bigint][]) => new Map(of)

  it('is nothing while the entries come to what is owned', () => {
    expect(
      notRecordedYet({
        // An asset that was held once, and one that never was
        owned: amounts(['USD', 40_00n], ['ACUSD', 0n], ['ACME', SHARE]),
        recorded: amounts(['USD', 40_00n], ['ACME', SHARE]),
        now,
      })
    ).toEqual([])
  })

  it('is money that comes in or leaves now', () => {
    expect(
      notRecordedYet({
        owned: amounts(['USD', 140_00n]),
        recorded: amounts(['USD', 40_00n]),
        now,
      })
    ).toEqual([{ at: now, asset: 'USD', amount: 100_00n, isExternal: true }])
    expect(
      notRecordedYet({
        owned: new Map(),
        recorded: amounts(['ACUSD', 5_000000n]),
        now,
      })
    ).toEqual([
      { at: now, asset: 'ACUSD', amount: -5_000000n, isExternal: true },
    ])
  })

  it('takes dollars for as much ACUSD as a conversion, and shares as a trade', () => {
    const inside = (input: Parameters<typeof notRecordedYet>[0]) => {
      const changes = notRecordedYet(input)
      expect(changes).toHaveLength(2)
      expect(moneyMoved({ owned: input.owned, changes })).toEqual({
        moneyIn: 0n,
        moneyOut: 0n,
      })
    }
    inside({
      owned: amounts(['USD', 60_00n], ['ACUSD', 40_000000n]),
      recorded: amounts(['USD', 100_00n]),
      now,
    })
    inside({
      owned: amounts(['USD', 53_75n], ['NOVA', SHARE]),
      recorded: amounts(['USD', 100_00n]),
      now,
    })
  })

  it('counts from now on, and leaves the past as it was', () => {
    // $40.00 since day 1, and $100.00 that has only just arrived
    const owned = amounts(['USD', 140_00n])
    const changes = notRecordedYet({
      owned,
      recorded: amounts(['USD', 40_00n]),
      now,
    })
    const totals = totalsOver({
      moments: [day(3), day(6), now],
      owned,
      changes,
      priceAt: () => 0n,
    })
    expect(totals.map(({ total }) => total)).toEqual([40_00n, 40_00n, 140_00n])
  })
})
