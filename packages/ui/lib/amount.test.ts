import { describe, expect, it } from 'vitest'

import {
  compareDecimals,
  formatAmount,
  formatCompactAmount,
  groupAmountInput,
  groupDigits,
  sanitizeAmount,
  splitDecimal,
  truncateDecimals,
} from './amount'

describe('splitDecimal', () => {
  it('splits sign, whole and fraction', () => {
    expect(splitDecimal('-0012.340')).toEqual({
      negative: true,
      whole: '12',
      fraction: '340',
    })
    expect(splitDecimal('5')).toEqual({
      negative: false,
      whole: '5',
      fraction: '',
    })
  })

  it.each(['', 'abc', '1e5', '1,000', '.5', '1.2.3'])('refuses %j', (text) => {
    expect(splitDecimal(text)).toBeNull()
  })
})

describe('groupDigits', () => {
  it.each([
    ['0', '0'],
    ['999', '999'],
    ['1000', '1,000'],
    ['1234567', '1,234,567'],
    [
      '123456789012345678901234567890',
      '123,456,789,012,345,678,901,234,567,890',
    ],
  ])('%s becomes %s', (digits, grouped) => {
    expect(groupDigits(digits)).toBe(grouped)
  })
})

describe('sanitizeAmount', () => {
  it.each([
    ['12.34', 2, '12.34'],
    ['12.349', 2, '12.34'],
    ['12.', 2, '12.'],
    ['.5', 2, '0.5'],
    ['1,234.5', 2, '1234.5'],
    ['$1,234.56 USD', 2, '1234.56'],
    ['1.2.3', 2, '1.23'],
    ['007', 2, '7'],
    ['0', 2, '0'],
    ['0.50', 2, '0.50'],
    ['-5', 2, '5'],
    ['1e3', 2, '13'],
    ['abc', 2, ''],
    ['12.5', 0, '12'],
    ['0.1234567', 6, '0.123456'],
  ])('%j with %i decimals becomes %j', (text, decimals, expected) => {
    expect(sanitizeAmount(text, decimals)).toBe(expected)
  })

  it('cuts extra decimals instead of rounding them', () => {
    expect(sanitizeAmount('0.999', 2)).toBe('0.99')
  })
})

describe('groupAmountInput', () => {
  it('groups the whole part and keeps a half typed fraction', () => {
    expect(groupAmountInput('1234567')).toBe('1,234,567')
    expect(groupAmountInput('1234.')).toBe('1,234.')
    expect(groupAmountInput('1234.50')).toBe('1,234.50')
    expect(groupAmountInput('')).toBe('')
  })
})

describe('truncateDecimals', () => {
  it('cuts toward zero', () => {
    expect(truncateDecimals('2500.759', 2)).toBe('2500.75')
    expect(truncateDecimals('2500.7', 2)).toBe('2500.7')
    expect(truncateDecimals('12.9', 0)).toBe('12')
    expect(truncateDecimals('-0.009', 2)).toBe('0.00')
  })
})

describe('compareDecimals', () => {
  it.each<[string, string, -1 | 0 | 1]>([
    ['1', '2', -1],
    ['2', '1', 1],
    ['1.50', '1.5', 0],
    ['0.1', '0.09', 1],
    ['-1', '0', -1],
    ['10', '9.999999', 1],
    ['12345678901234567890.000001', '12345678901234567890.000002', -1],
  ])('%s against %s is %i', (a, b, expected) => {
    expect(compareDecimals(a, b)).toBe(expected)
  })

  it('returns null for text that is not a decimal', () => {
    expect(compareDecimals('', '1')).toBeNull()
  })
})

describe('formatAmount', () => {
  it('groups the digits and pads the decimals', () => {
    expect(formatAmount('1234567.5', { minDecimals: 2 })).toEqual({
      sign: 1,
      digits: '1,234,567.50',
    })
  })

  it('keeps every digit of a value past the float range', () => {
    expect(formatAmount('123456789012345678901234.567891')?.digits).toBe(
      '123,456,789,012,345,678,901,234.567891'
    )
  })

  it('rounds half up when it shows fewer decimals', () => {
    expect(formatAmount('1.005', { maxDecimals: 2 })?.digits).toBe('1.01')
    expect(formatAmount('1.0049', { maxDecimals: 2 })?.digits).toBe('1')
    expect(formatAmount('9.999', { maxDecimals: 2 })?.digits).toBe('10')
    expect(formatAmount('0.5', { maxDecimals: 0 })?.digits).toBe('1')
  })

  it('reports no sign for a value that shows as zero', () => {
    expect(formatAmount('-0.00')?.sign).toBe(0)
    expect(formatAmount('-0.001', { maxDecimals: 2 })?.sign).toBe(0)
    expect(formatAmount('-0.01', { maxDecimals: 2 })?.sign).toBe(-1)
  })

  it('returns null for text that is not a decimal', () => {
    expect(formatAmount('n/a')).toBeNull()
  })
})

describe('formatCompactAmount', () => {
  it.each([
    ['487', '487'],
    ['22344.63', '22.3K'],
    ['1200000', '1.2M'],
    ['999.5', '1K'],
  ])('%s becomes %s', (value, digits) => {
    expect(formatCompactAmount(value)?.digits).toBe(digits)
  })

  it('reports no sign for a value that rounds to zero', () => {
    expect(formatCompactAmount('-0.4')?.sign).toBe(0)
    expect(formatCompactAmount('-0.5')?.sign).toBe(-1)
  })
})
