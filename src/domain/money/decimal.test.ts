import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  allocateUnits,
  atMost,
  divide,
  formatDecimal,
  MAX_SCALE,
  MoneyError,
  multiplyUnitsByRate,
  parseDecimal,
  rescale,
  type RoundingMode,
} from './decimal'

const scales = fc.integer({ min: 0, max: MAX_SCALE })
const units = fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n })
const modes: RoundingMode[] = [
  'up',
  'down',
  'ceil',
  'floor',
  'half-up',
  'half-even',
]

const codeOf = (attempt: () => unknown) => {
  try {
    attempt()
  } catch (error) {
    if (error instanceof MoneyError) return error.code
    throw error
  }
  return undefined
}

describe('parseDecimal', () => {
  it('reads whole and fractional values as minor units', () => {
    expect(parseDecimal('10.50', 2)).toBe(1050n)
    expect(parseDecimal('10.5', 2)).toBe(1050n)
    expect(parseDecimal('10', 2)).toBe(1000n)
    expect(parseDecimal('0.000001', 6)).toBe(1n)
    expect(parseDecimal('7', 0)).toBe(7n)
  })

  it('keeps every digit of a value far past the float range', () => {
    expect(parseDecimal('123456789012345678901234567890.123456', 6)).toBe(
      123456789012345678901234567890123456n
    )
  })

  it.each([
    '',
    ' ',
    ' 1',
    '1 ',
    '+1',
    '1e3',
    '1,000',
    '.5',
    '5.',
    '1.2.3',
    '0x10',
    '01',
    '00.5',
    'abc',
    'NaN',
    'Infinity',
    '１２',
  ])('refuses %j', (text) => {
    expect(codeOf(() => parseDecimal(text, 2))).toBe('INVALID_FORMAT')
  })

  it('refuses a value that is not a string', () => {
    expect(codeOf(() => parseDecimal(12.5 as unknown as string, 2))).toBe(
      'INVALID_FORMAT'
    )
  })

  it('refuses extra decimals instead of rounding them', () => {
    expect(codeOf(() => parseDecimal('10.505', 2))).toBe('TOO_MANY_DECIMALS')
    expect(codeOf(() => parseDecimal('1.0', 0))).toBe('TOO_MANY_DECIMALS')
  })

  it('refuses a negative value unless asked for signed input', () => {
    expect(codeOf(() => parseDecimal('-1.00', 2))).toBe('NEGATIVE_NOT_ALLOWED')
    expect(parseDecimal('-1.00', 2, { signed: true })).toBe(-100n)
  })

  it('refuses a negative zero', () => {
    expect(codeOf(() => parseDecimal('-0.00', 2, { signed: true }))).toBe(
      'INVALID_FORMAT'
    )
  })

  it('refuses a value wider than the database column', () => {
    expect(codeOf(() => parseDecimal('1'.padEnd(39, '0'), 0))).toBe(
      'OUT_OF_RANGE'
    )
    expect(parseDecimal('9'.repeat(38), 0)).toBe(10n ** 38n - 1n)
  })

  it('refuses a scale that is not a small whole number', () => {
    expect(codeOf(() => parseDecimal('1', -1))).toBe('INVALID_SCALE')
    expect(codeOf(() => parseDecimal('1', 1.5))).toBe('INVALID_SCALE')
    expect(codeOf(() => parseDecimal('1', MAX_SCALE + 1))).toBe('INVALID_SCALE')
  })
})

describe('atMost', () => {
  it('is the least of the value and the bounds, in the decimals of the asset', () => {
    expect(atMost('7719.79', 2, [2_000_00n])).toBe('2000.00')
    expect(atMost('100.00', 2, [2_000_00n, 942_74n])).toBe('100.00')
    expect(atMost('7719.79', 2, [2_000_00n, 942_74n])).toBe('942.74')
    expect(atMost('9.5', 6, [])).toBe('9.500000')
  })
})

describe('formatDecimal', () => {
  it('writes every decimal of the scale', () => {
    expect(formatDecimal(1050n, 2)).toBe('10.50')
    expect(formatDecimal(5n, 2)).toBe('0.05')
    expect(formatDecimal(0n, 2)).toBe('0.00')
    expect(formatDecimal(-5n, 2)).toBe('-0.05')
    expect(formatDecimal(42n, 0)).toBe('42')
    expect(formatDecimal(1n, 6)).toBe('0.000001')
  })

  it('round trips any value through its decimal string', () => {
    fc.assert(
      fc.property(units, scales, (value, scale) => {
        const text = formatDecimal(value, scale)
        expect(parseDecimal(text, scale, { signed: true })).toBe(value)
      })
    )
  })

  it('round trips any canonical decimal string through minor units', () => {
    const canonical = fc
      .tuple(
        fc.boolean(),
        fc.bigInt({ min: 0n, max: 10n ** 20n }),
        fc.integer({ min: 0, max: 8 }),
        fc.bigInt({ min: 0n, max: 10n ** 8n - 1n })
      )
      .map(([negative, whole, scale, fraction]) => {
        const digits = (fraction % 10n ** BigInt(scale))
          .toString()
          .padStart(scale, '0')
        const body = scale === 0 ? `${whole}` : `${whole}.${digits}`
        const isZero = /^[0.]+$/.test(body)
        return { text: negative && !isZero ? `-${body}` : body, scale }
      })
    fc.assert(
      fc.property(canonical, ({ text, scale }) => {
        const value = parseDecimal(text, scale, { signed: true })
        expect(formatDecimal(value, scale)).toBe(text)
      })
    )
  })
})

describe('divide', () => {
  it.each<[RoundingMode, bigint, bigint, bigint, bigint]>([
    // mode, 7/2, -7/2, 5/2, -5/2
    ['up', 4n, -4n, 3n, -3n],
    ['down', 3n, -3n, 2n, -2n],
    ['ceil', 4n, -3n, 3n, -2n],
    ['floor', 3n, -4n, 2n, -3n],
    ['half-up', 4n, -4n, 3n, -3n],
    ['half-even', 4n, -4n, 2n, -2n],
  ])('%s', (mode, a, b, c, d) => {
    expect(divide(7n, 2n, mode)).toBe(a)
    expect(divide(-7n, 2n, mode)).toBe(b)
    expect(divide(5n, 2n, mode)).toBe(c)
    expect(divide(-5n, 2n, mode)).toBe(d)
  })

  it('rounds to the nearest when the remainder is not a tie', () => {
    expect(divide(11n, 4n, 'half-up')).toBe(3n)
    expect(divide(9n, 4n, 'half-up')).toBe(2n)
    expect(divide(-11n, 4n, 'half-even')).toBe(-3n)
  })

  it('handles a negative denominator', () => {
    expect(divide(7n, -2n, 'floor')).toBe(-4n)
    expect(divide(-7n, -2n, 'down')).toBe(3n)
  })

  it('refuses to divide by zero', () => {
    expect(codeOf(() => divide(1n, 0n, 'down'))).toBe('DIVISION_BY_ZERO')
  })

  it('is exact when the division comes out even, in every mode', () => {
    fc.assert(
      fc.property(
        units,
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.constantFrom(...modes),
        (quotient, denominator, mode) => {
          expect(divide(quotient * denominator, denominator, mode)).toBe(
            quotient
          )
        }
      )
    )
  })

  it('never lands more than one unit from the exact quotient', () => {
    fc.assert(
      fc.property(
        units,
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.constantFrom(...modes),
        (numerator, denominator, mode) => {
          const result = divide(numerator, denominator, mode)
          const error = numerator - result * denominator
          expect(error > -denominator && error < denominator).toBe(true)
        }
      )
    )
  })

  it('orders the modes: floor <= down or up <= ceil', () => {
    fc.assert(
      fc.property(
        units,
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (numerator, denominator) => {
          const floor = divide(numerator, denominator, 'floor')
          const ceil = divide(numerator, denominator, 'ceil')
          for (const mode of modes) {
            const result = divide(numerator, denominator, mode)
            expect(result >= floor && result <= ceil).toBe(true)
          }
          expect(ceil - floor <= 1n).toBe(true)
        }
      )
    )
  })
})

describe('rescale', () => {
  it('is exact when it adds decimals', () => {
    expect(rescale(1050n, 2, 6, 'down')).toBe(10_500_000n)
  })

  it('rounds as asked when it drops decimals', () => {
    expect(rescale(10_509_999n, 6, 2, 'down')).toBe(1050n)
    expect(rescale(10_500_001n, 6, 2, 'up')).toBe(1051n)
  })

  it('comes back unchanged after a trip to a wider scale', () => {
    fc.assert(
      fc.property(units, fc.constantFrom(...modes), (value, mode) => {
        expect(rescale(rescale(value, 2, 6, mode), 6, 2, mode)).toBe(value)
      })
    )
  })
})

describe('multiplyUnitsByRate', () => {
  it('multiplies a quantity by a price into the quote scale', () => {
    // 1.5 shares at 123.4567 is 185.18505
    const price = { value: 1_234_567n, scale: 4 }
    expect(multiplyUnitsByRate(1_500_000n, 6, price, 2, 'up')).toBe(18519n)
    expect(multiplyUnitsByRate(1_500_000n, 6, price, 2, 'down')).toBe(18518n)
  })

  it('is exact when the target scale holds the whole product', () => {
    const rate = { value: 15n, scale: 1 }
    expect(multiplyUnitsByRate(250n, 2, rate, 6, 'down')).toBe(3_750_000n)
  })

  it('is the identity at a rate of one', () => {
    fc.assert(
      fc.property(units, scales, (value, scale) => {
        const one = { value: 10n ** 4n, scale: 4 }
        expect(multiplyUnitsByRate(value, scale, one, scale, 'half-even')).toBe(
          value
        )
      })
    )
  })
})

describe('allocateUnits', () => {
  it('gives the spare units to the largest remainders', () => {
    expect(allocateUnits(100n, [1n, 1n, 1n])).toEqual([34n, 33n, 33n])
    expect(allocateUnits(5n, [3n, 7n])).toEqual([2n, 3n])
    expect(allocateUnits(1n, [1n, 2n])).toEqual([0n, 1n])
  })

  it('gives nothing to a zero weight', () => {
    expect(allocateUnits(10n, [0n, 1n, 0n])).toEqual([0n, 10n, 0n])
  })

  it('splits a negative total the same way', () => {
    expect(allocateUnits(-100n, [1n, 1n, 1n])).toEqual([-34n, -33n, -33n])
  })

  it('refuses weights it cannot use', () => {
    expect(codeOf(() => allocateUnits(1n, []))).toBe('INVALID_WEIGHTS')
    expect(codeOf(() => allocateUnits(1n, [0n, 0n]))).toBe('INVALID_WEIGHTS')
    expect(codeOf(() => allocateUnits(1n, [1n, -1n]))).toBe('INVALID_WEIGHTS')
  })

  const weights = fc
    .array(fc.bigInt({ min: 0n, max: 10n ** 9n }), {
      minLength: 1,
      maxLength: 12,
    })
    .filter((list) => list.some((weight) => weight > 0n))

  it('never loses or invents a unit', () => {
    fc.assert(
      fc.property(units, weights, (total, list) => {
        const parts = allocateUnits(total, list)
        expect(parts).toHaveLength(list.length)
        expect(parts.reduce((sum, part) => sum + part, 0n)).toBe(total)
      })
    )
  })

  it('keeps every part within one unit of its exact share', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 30n }),
        weights,
        (total, list) => {
          const weightSum = list.reduce((sum, weight) => sum + weight, 0n)
          allocateUnits(total, list).forEach((part, index) => {
            const floor = (total * list[index]) / weightSum
            expect(part === floor || part === floor + 1n).toBe(true)
          })
        }
      )
    )
  })
})
