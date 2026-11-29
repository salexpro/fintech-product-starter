import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { ASSET_CODES, getAsset, getInstrument, isAssetCode } from './assets'
import { MoneyError } from './decimal'
import {
  add,
  allocate,
  compare,
  isNegative,
  isPositive,
  isZero,
  money,
  multiplyByRate,
  negate,
  parseMoney,
  subtract,
  toDecimalString,
  zero,
} from './money'
import { amountSchema, assetCodeSchema } from './schema'

const amounts = fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n })
const assets = fc.constantFrom(...ASSET_CODES)

describe('assets', () => {
  it('defines the scales the ledger stores', () => {
    expect(getAsset('USD').scale).toBe(2)
    expect(getAsset('ACUSD').scale).toBe(6)
    expect(getAsset('ACME').scale).toBe(6)
    expect(getInstrument('ACME').priceScale).toBe(4)
  })

  it('refuses unknown codes, including inherited property names', () => {
    expect(isAssetCode('EUR')).toBe(false)
    expect(isAssetCode('toString')).toBe(false)
    expect(() => getAsset('EUR')).toThrow(RangeError)
    expect(() => getInstrument('constructor')).toThrow(RangeError)
  })
})

describe('Money', () => {
  it('parses and writes the API decimal string', () => {
    expect(parseMoney('10.5', 'USD')).toEqual(money(1050n, 'USD'))
    expect(toDecimalString(money(1050n, 'USD'))).toBe('10.50')
    expect(toDecimalString(money(1_500_000n, 'ACUSD'))).toBe('1.500000')
  })

  it('round trips any amount of any asset', () => {
    fc.assert(
      fc.property(amounts, assets, (amount, asset) => {
        const value = money(amount, asset)
        expect(
          parseMoney(toDecimalString(value), asset, { signed: true })
        ).toEqual(value)
      })
    )
  })

  it('adds and subtracts exactly', () => {
    fc.assert(
      fc.property(amounts, amounts, assets, (a, b, asset) => {
        const sum = add(money(a, asset), money(b, asset))
        expect(sum.amount).toBe(a + b)
        expect(subtract(sum, money(b, asset))).toEqual(money(a, asset))
      })
    )
  })

  it('compares by amount', () => {
    expect(compare(money(1n, 'USD'), money(2n, 'USD'))).toBe(-1)
    expect(compare(money(2n, 'USD'), money(2n, 'USD'))).toBe(0)
    expect(compare(money(3n, 'USD'), money(2n, 'USD'))).toBe(1)
  })

  it('refuses to mix assets', () => {
    const attempt = () => add(money(1n, 'USD'), money(1n, 'ACUSD'))
    expect(attempt).toThrow(MoneyError)
    expect(() => compare(money(1n, 'USD'), money(1n, 'ACME'))).toThrow(
      /USD with ACME/
    )
  })

  it('answers sign questions', () => {
    expect(isZero(zero('USD'))).toBe(true)
    expect(isPositive(money(1n, 'USD'))).toBe(true)
    expect(isNegative(negate(money(1n, 'USD')))).toBe(true)
  })

  it('converts through a rate into another asset', () => {
    // 2.5 ACME at 101.0050 USD
    const price = { value: 1_010_050n, scale: 4 }
    expect(
      multiplyByRate(money(2_500_000n, 'ACME'), price, 'USD', 'up')
    ).toEqual(money(25252n, 'USD'))
    expect(
      multiplyByRate(money(2_500_000n, 'ACME'), price, 'USD', 'down')
    ).toEqual(money(25251n, 'USD'))
  })

  it('allocates without losing a unit', () => {
    fc.assert(
      fc.property(
        amounts,
        assets,
        fc.array(fc.bigInt({ min: 1n, max: 1000n }), {
          minLength: 1,
          maxLength: 8,
        }),
        (amount, asset, weights) => {
          const parts = allocate(money(amount, asset), weights)
          expect(parts.every((part) => part.asset === asset)).toBe(true)
          expect(parts.reduce((sum, part) => sum + part.amount, 0n)).toBe(
            amount
          )
        }
      )
    )
  })
})

describe('schemas', () => {
  it('parses a positive decimal string to minor units', () => {
    expect(amountSchema('USD').parse('12.34')).toBe(1234n)
    expect(amountSchema('ACUSD').parse('0.000001')).toBe(1n)
  })

  it.each([['0'], ['0.00'], ['-1'], ['1.234'], ['1e2'], ['']])(
    'refuses %j',
    (text) => {
      expect(amountSchema('USD').safeParse(text).success).toBe(false)
    }
  )

  it('refuses a JSON number, which is a float', () => {
    expect(amountSchema('USD').safeParse(12.34).success).toBe(false)
  })

  it('accepts known asset codes only', () => {
    expect(assetCodeSchema.parse('ACUSD')).toBe('ACUSD')
    expect(assetCodeSchema.safeParse('EUR').success).toBe(false)
  })
})
