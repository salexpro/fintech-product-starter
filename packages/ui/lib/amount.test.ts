import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  compareDecimals,
  deleteAmount,
  finishAmount,
  formatAmount,
  formatAmountInFull,
  formatAmountInput,
  formatCompactAmount,
  groupDigits,
  isAmountInputValue,
  readPastedAmount,
  splitDecimal,
  startTyping,
  truncateDecimals,
  typeAmount,
  type TypedAmount,
  type TypingOptions,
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

describe('readPastedAmount, on the cases sanitizeAmount had', () => {
  it.each([
    ['12.34', 2, '12.34'],
    ['.5', 2, '0.5'],
    ['1,234.5', 2, '1234.5'],
    ['$1,234.56 USD', 2, '1234.56'],
    ['007', 2, '7'],
    ['0', 2, '0'],
    ['0.50', 2, '0.50'],
    ['12.5', 0, '12'],
    ['0.1234567', 6, '0.123456'],
    // sanitizeAmount kept the point: "12.". Typing still does
    ['12.', 2, '12'],
  ])('%j with %i decimals becomes %j', (text, decimals, value) => {
    expect(readPastedAmount(text, decimals)).toEqual({ ok: true, value })
  })

  it('cuts extra decimals instead of rounding them', () => {
    expect(readPastedAmount('0.999', 2)).toEqual({ ok: true, value: '0.99' })
  })

  it('refuses what sanitizeAmount guessed at', () => {
    // It gave 12.34, but in German this is 12349
    expect(readPastedAmount('12.349', 2)).toEqual({
      ok: false,
      reason: 'ambiguous',
    })
    // It gave 1.23, 5, 13 and ""
    for (const text of ['1.2.3', '-5', '1e3', 'abc']) {
      expect(readPastedAmount(text, 2)).toEqual({
        ok: false,
        reason: 'invalid',
      })
    }
  })
})

describe('formatAmountInput', () => {
  it.each([
    ['1234567', undefined, '1,234,567'],
    ['1234.', undefined, '1,234.'],
    ['1234.50', undefined, '1,234.50'],
    ['', undefined, ''],
    ['0.', undefined, '0.'],
    ['1234567.89', 'de-DE', '1.234.567,89'],
    ['1234.', 'de-DE', '1.234,'],
    ['1234567.89', 'fr-FR', '1\u202f234\u202f567,89'],
    ['1234.5', 'pt-PT', '1234,5'],
    ['1234567.5', 'pt-PT', '1\u00a0234\u00a0567,5'],
    ['1234567.5', 'de-CH', "1'234'567.5"],
    ['1234567', 'en-IN', '12,34,567'],
    ['1234.5', 'ar-EG', '1,234.5'],
  ])('%j in %s shows %j', (value, locale, shown) => {
    expect(formatAmountInput(value, locale)).toBe(shown)
  })

  it('keeps every digit of a value past the float range', () => {
    expect(formatAmountInput('123456789012345678901234.567891')).toBe(
      '123,456,789,012,345,678,901,234.567891'
    )
  })

  it.each(['1,234', '-5', '007', '.5', 'abc'])(
    'shows %j, which is not a field value, as given',
    (value) => {
      expect(isAmountInputValue(value)).toBe(false)
      expect(formatAmountInput(value)).toBe(value)
    }
  )
})

/** Types one key at the end. A refused key changes nothing. */
function typeAtEnd(typed: TypedAmount, key: string, options: TypingOptions) {
  const end = typed.value.length
  return key === '⌫'
    ? deleteAmount(typed, end - 1, end, options)
    : (typeAmount(typed, end, end, key, options) ?? typed)
}

/** Types each key at the end of an empty field, as a person would. */
function typeAll(keys: string, maxDecimals: number, locale = 'en-US') {
  let typed = startTyping('')
  for (const key of keys) {
    typed = typeAtEnd(typed, key, { maxDecimals, locale })
  }
  return typed
}

/** An amount without zeros that say nothing, to compare two of them. */
const plain = (value: string) => {
  const [whole, fraction = ''] = value.split('.')
  const digits = fraction.replace(/0+$/, '')
  return (whole.replace(/^0+/, '') || '0') + (digits && `.${digits}`)
}

/**
 * Every amount a person can read in a text, by the way it is written and
 * nothing else: one decimal mark at most, and the other mark, if it is
 * there, between groups of three. This is the rule the field is held to,
 * written a second time and without a word of how the field does it.
 */
function readings(text: string, maxDecimals: number): Set<string> {
  const found = new Set<string>()
  for (const [decimal, group] of [
    ['.', ','],
    [',', '.'],
  ]) {
    const [whole, fraction = '', ...more] = text.split(decimal)
    const inGroups = new RegExp(`^[1-9]\\d{0,2}(?:\\${group}\\d{3})+$`)
    if (
      more.length === 0 &&
      /^\d*$/.test(fraction) &&
      fraction.length <= maxDecimals &&
      (/^\d+$/.test(whole) || inGroups.test(whole))
    ) {
      found.add(plain(`${whole.replaceAll(group, '')}.${fraction}`))
    }
  }
  return found
}

/** The two locales whose marks are each other's, with their group mark. */
const locales = [
  ['en-US', ','],
  ['de-DE', '.'],
] as const

describe('typeAmount', () => {
  it.each([
    // The two the reviewer typed: a mark before three digits is grouping
    ['1,500.00', 2, '1500.00'],
    ['1.500,00', 2, '1500.00'],
    ['1,500', 2, '1500'],
    ['1.500', 2, '1500'],
    ['1,234,567.89', 2, '1234567.89'],
    ['1.234.567,89', 2, '1234567.89'],
    ['12,34,567.89', 2, '1234567.89'],
    // One or two digits after a mark are decimals, whichever mark it is
    ['12,5', 2, '12.5'],
    ['10,50', 2, '10.50'],
    ['10.50', 2, '10.50'],
    // More decimals: the marks of en-US decide
    ['1,500', 6, '1500'],
    ['1.500', 6, '1.500'],
    ['1,234.56', 6, '1234.56'],
    ['128.405', 4, '128.405'],
    // A second mark says what the first one was
    ['1.234,56', 6, '1234.56'],
    ['1.234.567', 6, '1234567'],
    ['1.234.567,891', 6, '1234567.891'],
    // Four digits after a mark are no group
    ['1,2345', 6, '1.2345'],
    // Nor are they decimals of a dollar: the amount goes on
    ['1,5000', 2, '15000'],
    // A zero begins no group
    ['0,500', 2, '0.50'],
    ['0,123456', 6, '0.123456'],
    // With no room for the digits, they show once they make a group
    ['10,5', 0, '10.'],
    ['1,500', 0, '1500'],
    ['1,50', 1, '1.5'],
    ['1,500', 1, '1500'],
    ['1234', 0, '1234'],
    ['0.999', 2, '0.99'],
    ['1.12345678', 6, '1.123456'],
    ['-1a2.3.4e', 2, '12.34'],
    ["1 234'5", 2, '12345'],
    [',5', 2, '0.5'],
    ['007', 2, '7'],
    ['0', 2, '0'],
    // A key that bounced
    ['1,,500', 2, '1500'],
    ['1..5', 6, '1.5'],
    // A mark typed over another settles which one it is
    ['1,.500', 2, '1.50'],
  ])('typing %j with %i decimals gives %j', (keys, decimals, value) => {
    expect(typeAll(keys, decimals).value).toBe(value)
  })

  it.each([
    ['1.500', 6, '1500'],
    ['1,500', 6, '1.500'],
    ['1.234,56', 6, '1234.56'],
    ['1,234.56', 6, '1234.56'],
    ['1,500.00', 2, '1500.00'],
    ['12.5', 6, '12.5'],
  ])(
    'typing %j with %i decimals in de-DE gives %j',
    (keys, decimals, value) => {
      expect(typeAll(keys, decimals, 'de-DE').value).toBe(value)
    }
  )

  it('says so when a mark was taken for grouping, or could have been', () => {
    for (const [keys, decimals] of [
      ['1,500', 2],
      ['1.500', 2],
      ['1,500.00', 2],
      ['1,500', 6],
      ['1.500', 6],
      ['1234,567', 6],
    ] as const) {
      expect(typeAll(keys, decimals).twoWays, keys).toBe(true)
    }
    for (const [keys, decimals] of [
      ['1500.00', 2],
      ['12,5', 2],
      ['12,50', 6],
      ['0,500', 6],
      ['1234.567', 6],
    ] as const) {
      expect(typeAll(keys, decimals).twoWays, keys).toBe(false)
    }
  })

  it('goes on saying so until the amount is gone', () => {
    expect(typeAll('1.2345', 6).twoWays).toBe(true)
    expect(typeAll('1,500⌫', 2).twoWays).toBe(true)
    expect(typeAll('1,500⌫⌫⌫⌫⌫', 2)).toEqual(startTyping(''))
  })

  it('takes a point that nobody typed for the decimal mark it is', () => {
    // Max or a paste put it there, or the person left the field
    const options = { maxDecimals: 2 }
    expect(typeAmount(startTyping('913.46'), 6, 6, '9', options)).toBeNull()
    expect(typeAmount(startTyping('10.50'), 5, 5, '0', options)).toBeNull()
    expect(typeAmount(startTyping('913.46'), 6, 6, ',', options)).toBeNull()
  })

  it.each(['-', '+', 'a', 'e', ' ', "'", '1,2'])('refuses %j', (text) => {
    expect(
      typeAmount(startTyping('12'), 2, 2, text, { maxDecimals: 2 })
    ).toBeNull()
  })

  /**
   * Visits every text of up to `length` keys, with what the field holds
   * after typing it. Two digits are enough: a zero, and one that is not.
   */
  function everyText(
    length: number,
    options: TypingOptions,
    visit: (text: string, typed: TypedAmount, before: TypedAmount) => void
  ) {
    const walk = (text: string, before: TypedAmount) => {
      for (const key of ['1', '0', ',', '.']) {
        const typed = typeAtEnd(before, key, options)
        visit(text + key, typed, before)
        if (text.length + 1 < length) walk(text + key, typed)
      }
    }
    walk('', startTyping(''))
  }

  it.each(
    locales.flatMap(([locale, separator]) =>
      [0, 1, 2, 3, 6].map(
        (maxDecimals) => [locale, maxDecimals, separator] as const
      )
    )
  )(
    'never ends as another amount than a person reads: every text of eight keys, %s, %i decimals',
    (locale, maxDecimals, separator) => {
      const seen = { one: 0, two: 0 }
      const wrong: string[] = []
      everyText(8, { maxDecimals, locale }, (keys, typed) => {
        // A zero in front goes from the screen with the next digit
        const text = keys.replace(/^0+(?=\d)/, '')
        const read = readings(text, maxDecimals)
        if (read.size === 0) return
        seen[read.size === 1 ? 'one' : 'two'] += 1
        const [only] = read
        // Two readings are one mark before three digits. The marks of the
        // locale decide: the text without its group mark, or as decimals
        const byLocale = text.replace(separator, '').replace(/[.,]/, '.')
        const expected = read.size === 1 ? only : plain(byLocale)
        // Never in silence, for that or for a mark that only makes groups
        const isSaid = read.size === 2 || /[.,]\d{3}.*[.,]/.test(text)
        if (plain(typed.value) !== expected || (isSaid && !typed.twoWays)) {
          wrong.push(`${keys} gave ${typed.value}, not ${expected}`)
        }
      })
      expect(wrong.slice(0, 5)).toEqual([])
      expect(seen.one).toBeGreaterThan(1000)
      expect(seen.two > 0).toBe(maxDecimals > 2)
    }
  )

  it.each(locales)(
    'takes back the last key with Backspace, and never makes the amount larger, in %s',
    (locale) => {
      for (const maxDecimals of [0, 2, 6]) {
        const options = { maxDecimals, locale }
        const wrong: string[] = []
        everyText(7, options, (text, typed, before) => {
          if (typed.value === before.value) return
          const back = typeAtEnd(typed, '⌫', options)
          // Where the decimal mark was on screen, it stays: 1.2345 is not
          // 1,234 after a Backspace
          const onScreen = finishAmount(typed.value.slice(0, -1))
          const isRight =
            back.value === before.value ||
            (typed.value.includes('.') &&
              !before.value.includes('.') &&
              finishAmount(back.value) === onScreen)
          const grew = compareDecimals(
            finishAmount(back.value) || '0',
            finishAmount(typed.value)
          )
          if (!isRight || grew === 1) {
            wrong.push(`${text}: ${typed.value} became ${back.value}`)
          }
        })
        expect(wrong.slice(0, 5)).toEqual([])
      }
    }
  )

  const amount = fc.record({
    whole: fc.stringMatching(/^[1-9]\d{0,11}$/),
    fraction: fc.stringMatching(/^\d{0,6}$/),
    maxDecimals: fc.constantFrom(0, 2, 4, 6),
    locale: fc.constantFrom('en-US', 'de-DE'),
  })

  it('gives a long amount as well, written either way or not grouped, with slips taken back', () => {
    fc.assert(
      fc.property(
        amount,
        fc.constantFrom([',', '.'], ['.', ','], ['', '.'], ['', ',']),
        fc.array(fc.tuple(fc.nat(30), fc.constantFrom('7', ',', '.'))),
        ({ whole, fraction, maxDecimals, locale }, [group, decimal], slips) => {
          const kept = fraction.slice(0, maxDecimals)
          const text =
            groupDigits(whole).replaceAll(',', group) +
            (kept ? decimal + kept : '')
          const read = readings(text, maxDecimals)
          // With two ways to read it, the test above has the say
          fc.pre(read.size === 1)

          const options = { maxDecimals, locale }
          let typed = startTyping('')
          for (const [index, key] of [...text].entries()) {
            for (const [at, slip] of slips) {
              if (at !== index) continue
              const slipped = typeAtEnd(typed, slip, options)
              // Seen, and taken back
              if (slipped.value !== typed.value) {
                const back = typeAtEnd(slipped, '⌫', options)
                if (back.value === typed.value) typed = back
              }
            }
            typed = typeAtEnd(typed, key, options)
          }
          expect(read).toEqual(new Set([plain(typed.value)]))
        }
      ),
      { numRuns: 1000 }
    )
  })
})

describe('typeAmount, with the caret in the middle', () => {
  const place = (
    value: string,
    start: number,
    end: number,
    text: string,
    maxDecimals: number,
    locale?: string
  ) => typeAmount(startTyping(value), start, end, text, { maxDecimals, locale })

  it('places a mark where it is typed', () => {
    expect(place('1234', 2, 2, ',', 2)?.value).toBe('12.34')
    expect(place('1234', 1, 1, '.', 6)?.value).toBe('1.234')
    expect(place('1.5', 1, 2, ',', 2)?.value).toBe('1.5')
    expect(place('12.5', 0, 4, ',', 2)?.value).toBe('0.')
  })

  it('changes nothing for a mark where the field groups by itself', () => {
    for (const mark of [',', '.']) {
      expect(place('1500', 1, 1, mark, 2)).toEqual(startTyping('1500', true))
    }
    expect(place('1500', 1, 1, ',', 6)).toEqual(startTyping('1500', true))
    expect(place('1500', 1, 1, '.', 6, 'de-DE')?.value).toBe('1500')
    expect(place('1234.56', 1, 1, ',', 2)?.value).toBe('1234.56')
  })

  it('refuses a mark that would push digits past the decimals allowed', () => {
    expect(place('12345', 1, 1, ',', 2)?.value).toBe('12345')
    expect(place('10', 1, 1, '.', 0)?.value).toBe('10')
  })

  it('refuses a second point', () => {
    expect(place('12.34', 2, 2, '.', 2)?.value).toBe('12.34')
    expect(place('12.3', 4, 4, ',', 2)).toBeNull()
  })

  it('refuses a digit instead of cutting one the person did not touch', () => {
    expect(place('0.99', 3, 3, '1', 2)?.value).toBe('0.99')
    expect(place('10.', 3, 3, '5', 0)).toBeNull()
  })

  it('takes a run of digits', () => {
    expect(place('12', 2, 2, '345', 2)?.value).toBe('12345')
    expect(place('1.2', 3, 3, '34', 2)?.value).toBe('1.2')
  })

  it('edits what is on screen: a digit goes in where it was typed, or not at all', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^(0|[1-9]\d{0,8})(\.\d{0,6})?$/),
        fc.nat(20),
        fc.constantFrom(0, 2, 6),
        (value, at, maxDecimals) => {
          fc.pre(at < value.length)
          const next = value.slice(0, at) + '7' + value.slice(at)
          const typed = place(value, at, at, '7', maxDecimals)!
          const isFull = (next.split('.')[1] ?? '').length > maxDecimals
          expect(plain(typed.value)).toBe(plain(isFull ? value : next))
        }
      )
    )
  })

  it('ends as the amount whose digits went in, in any order, and then its mark', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[1-9]\d{0,8}$/),
        fc.stringMatching(/^\d{1,6}$/),
        fc.constantFrom(2, 6),
        fc.constantFrom('.', ','),
        fc.constantFrom(...locales),
        fc.array(fc.nat(), { minLength: 16, maxLength: 16 }),
        (whole, fraction, maxDecimals, mark, [locale, separator], picks) => {
          const options = { maxDecimals, locale }
          const decimals = fraction.slice(0, maxDecimals)
          const digits = [...(whole + decimals)]
          // The digits in the order of the picks, the first one first: a
          // zero in front of nothing goes as soon as it is typed
          const order = digits
            .map((_, index) => index)
            .slice(1)
            .toSorted((a, b) => picks[a] - picks[b])
          const placed = [0]
          let typed = typeAtEnd(startTyping(''), digits[0], options)
          for (const index of order) {
            const at = placed.filter((other) => other < index).length
            typed = typeAmount(typed, at, at, digits[index], options)!
            placed.push(index)
          }
          expect(typed.value).toBe(whole + decimals)

          const at = whole.length
          typed = typeAmount(typed, at, at, mark, options)!
          if (decimals.length % 3 === 0 && mark === separator) {
            // On screen the field has that very mark there already
            expect(typed).toEqual(startTyping(whole + decimals, true))
          } else {
            expect(typed.value).toBe(`${whole}.${decimals}`)
            const read = readings(whole + mark + decimals, maxDecimals)
            expect(read).toContain(plain(typed.value))
            if (read.size === 2) expect(typed.twoWays).toBe(true)
          }
        }
      )
    )
  })
})

describe('deleteAmount', () => {
  it.each<[string, number, number, string]>([
    ['10.50', 2, 3, '1050'],
    ['1234', 3, 4, '123'],
    ['0.5', 0, 1, '0.5'],
    ['1.5', 0, 1, '0.5'],
    ['1000', 0, 1, '0'],
    ['5', 0, 1, ''],
  ])('removing %j from %i to %i gives %j', (value, start, end, next) => {
    expect(
      deleteAmount(startTyping(value), start, end, { maxDecimals: 2 }).value
    ).toBe(next)
  })

  it('takes back the last key: the mark in 1,500 is the decimal mark of 1,50', () => {
    expect(typeAll('1,500⌫', 2).value).toBe('1.50')
    expect(typeAll('1,500⌫5', 2).value).toBe('1505')
    expect(typeAll('1500⌫', 2).value).toBe('150')
  })

  it('keeps a decimal mark that was on screen, and says how it reads', () => {
    expect(typeAll('1,2345⌫', 6)).toEqual(startTyping('1.234', true))
  })
})

describe('formatAmountInFull', () => {
  it.each([
    ['1500', 2, undefined, '1,500.00'],
    ['1500.', 2, undefined, '1,500.00'],
    ['1500', 6, 'de-DE', '1.500,00'],
    // Three decimals would look like a group
    ['1.234', 6, undefined, '1.234000'],
    ['1.500', 6, undefined, '1.50'],
    ['1500', 0, undefined, '1,500'],
    ['', 2, undefined, ''],
  ])('%j with %i decimals in %s is %j', (value, maxDecimals, locale, text) => {
    expect(formatAmountInFull(value, { maxDecimals, locale })).toBe(text)
  })
})

describe('finishAmount', () => {
  it.each([
    ['12.', '12'],
    ['0.', '0'],
    ['12.5', '12.5'],
    ['', ''],
  ])('%j becomes %j', (value, finished) => {
    expect(finishAmount(value)).toBe(finished)
  })
})

describe('readPastedAmount', () => {
  it.each([
    ['1.234,56', 2, '1234.56'],
    ['1,234.56', 2, '1234.56'],
    ['1 234,56', 2, '1234.56'],
    ['1\u00a0234,56', 2, '1234.56'],
    ['1\u202f234,56', 2, '1234.56'],
    ['1\u2009234,56', 2, '1234.56'],
    ["1'234.56", 2, '1234.56'],
    ['1\u2019234.56', 2, '1234.56'],
    ['1,234,567', 2, '1234567'],
    ['1.234.567', 0, '1234567'],
    ['1.234.567,891', 2, '1234567.89'],
    ['12,34,567.5', 2, '1234567.5'],
    ['10,50', 2, '10.50'],
    ['10,5', 0, '10'],
    ['0,123', 6, '0.123'],
    ['1234,567', 2, '1234.56'],
    ['12.3456', 2, '12.34'],
    ['€ 1.234,56', 2, '1234.56'],
    ['1.234,56 EUR', 2, '1234.56'],
    ['CHF 1\u2019234.56', 2, '1234.56'],
    ['$1,234.567 USD', 2, '1234.56'],
    ['123456789012345678901234.567891', 6, '123456789012345678901234.567891'],
  ])('%j with %i decimals is %j', (text, decimals, value) => {
    expect(readPastedAmount(text, decimals)).toEqual({ ok: true, value })
  })

  it.each([
    ['1,234', 2],
    ['1.234', 2],
    ['1,234', 6],
    ['1.234', 6],
    ['1,234', 0],
    ['100,000', 2],
    ['12.349', 2],
    ['999.999', 6],
  ])('refuses %j with %i decimals as ambiguous', (text, decimals) => {
    expect(readPastedAmount(text, decimals)).toEqual({
      ok: false,
      reason: 'ambiguous',
    })
  })

  it.each([
    '1.2.3',
    '1,234.567.8',
    '1,23,45',
    '1 234,56 7',
    '1e3',
    '-5',
    '+5',
    'abc',
    '',
    ',',
  ])('refuses %j as not an amount', (text) => {
    expect(readPastedAmount(text, 2)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('refuses a text longer than any amount, whatever is in it', () => {
    expect(readPastedAmount('1'.repeat(100), 2).ok).toBe(true)
    expect(readPastedAmount('1'.repeat(101), 2)).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  it('takes an amount from a padded line, however wide the line is', () => {
    const line = `${' '.repeat(120)}1,234.56${' '.repeat(120)}`
    expect(readPastedAmount(line, 2)).toEqual({ ok: true, value: '1234.56' })
  })

  const locales = [
    'en-US',
    'en-GB',
    'en-IN',
    'de-DE',
    'de-CH',
    'fr-FR',
    'fr-CH',
    'pt-PT',
    'pt-BR',
    'es-ES',
    'es-MX',
    'it-IT',
    'nl-NL',
    'sv-SE',
    'pl-PL',
    'ru-RU',
    'ja-JP',
  ]
  const styles: Intl.NumberFormatOptions[] = [
    {},
    { style: 'currency', currency: 'EUR' },
    { style: 'currency', currency: 'CHF', currencyDisplay: 'code' },
  ]

  it('reads an amount Intl wrote exactly, or refuses it as ambiguous', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 20n }),
        fc.constantFrom(0, 2, 6),
        fc.constantFrom(...locales),
        fc.constantFrom(...styles),
        (units, decimals, locale, style) => {
          const digits = units.toString().padStart(decimals + 1, '0')
          const whole = digits.slice(0, digits.length - decimals)
          const fraction = digits
            .slice(digits.length - decimals)
            .replace(/0+$/, '')
          const value = fraction ? `${whole}.${fraction}` : whole
          const written = new Intl.NumberFormat(locale, {
            ...style,
            numberingSystem: 'latn',
            minimumFractionDigits: fraction.length,
            maximumFractionDigits: fraction.length,
          }).format(value as Intl.StringNumericLiteral)
          const read = readPastedAmount(written, decimals)
          if (read.ok) expect(read.value).toBe(value)
          else expect(read.reason).toBe('ambiguous')
        }
      ),
      { numRuns: 1000 }
    )
  })

  it.each([
    '$22.3K',
    '22.3K',
    '1.2M',
    '22,3 mil',
    '1,2 Mio.',
    '22,3 tys.',
    '1.5L',
    '12 lakh',
    '99¢',
    '99\uffe0',
    '50 cents',
    '1.2万',
    '2,3 млн',
    'K$5',
    'M$ 1.5',
    'MM$ 22,3',
    '22,3 MM$',
    'MUS$ 1.500,5',
    'MLN$ 5',
    'KK$ 5',
    'MM\u00a5 5',
    'T$ 5',
    'L\u00a3 5',
    'L$ 5',
    'B$ 5',
    '1,5 G$',
    'KA$ 5',
    '1.5 lak',
    '1.5 LAK',
    '5 kr',
    '12 zł',
    '12.50 Usd',
    '12.50 XYZ',
    '€ 12.50 €€',
  ])('refuses %j, whose words are not only a currency', (text) => {
    expect(readPastedAmount(text, 6)).toEqual({ ok: false, reason: 'invalid' })
  })

  it.each([
    ['€ 1.234,56', '1234.56'],
    ['1.234,56 EUR', '1234.56'],
    ['USD 12.50', '12.50'],
    ['12.50 usd', '12.50'],
    ['R$ 5,00', '5.00'],
    ['CHF 1\u2019234.50', '1234.50'],
    ['US$12.50', '12.50'],
    ['CA$ 1,234.56', '1234.56'],
    ['A$5', '5'],
    ['HK$ 100', '100'],
    ['CN¥1,234,567', '1234567'],
    ['NZ$ 12.50', '12.50'],
    ['12,50 MX$', '12.50'],
    ['UK£5', '5'],
    ['GB£1,234.50', '1234.50'],
    ['MOP$1,234.50', '1234.50'],
    ['1234,50 MOP$', '1234.50'],
    ['WS$1,234.50', '1234.50'],
    ['S$ 1,234.50', '1234.50'],
    ['₹ 12,34,567.50', '1234567.50'],
    ['$1,234.56 USD', '1234.56'],
  ])('reads %j, marked with a currency only, as %j', (text, value) => {
    expect(readPastedAmount(text, 2)).toEqual({ ok: true, value })
  })

  it('knows every place symbol the engine writes for a currency', () => {
    // Every locale the engine has data for: languages, then scripts,
    // then regions. A tag is known when it resolves to itself.
    const known = (tag: string) => {
      try {
        return new Intl.NumberFormat(tag).resolvedOptions().locale === tag
      } catch {
        return false
      }
    }
    const lower = 'abcdefghijklmnopqrstuvwxyz'
    const upper = lower.toUpperCase()
    const languages: string[] = []
    for (const a of lower) {
      for (const b of lower) {
        if (known(a + b)) languages.push(a + b)
        for (const c of lower) if (known(a + b + c)) languages.push(a + b + c)
      }
    }
    const scripts = ['Latn', 'Cyrl', 'Arab', 'Hans', 'Hant', 'Deva', 'Beng']
    const bases = [...languages]
    for (const language of languages) {
      for (const script of scripts) {
        if (known(`${language}-${script}`)) bases.push(`${language}-${script}`)
      }
    }
    const regions = ['001', '150', '419']
    for (const a of upper) for (const b of upper) regions.push(a + b)
    const locales = [...bases]
    for (const base of bases) {
      for (const region of regions) {
        if (known(`${base}-${region}`)) locales.push(`${base}-${region}`)
      }
    }
    expect(locales.length).toBeGreaterThan(500)

    const written = new Set<string>()
    for (const locale of locales) {
      for (const currency of Intl.supportedValuesOf('currency')) {
        for (const currencyDisplay of ['symbol', 'narrowSymbol'] as const) {
          const symbol = new Intl.NumberFormat(locale, {
            style: 'currency',
            currency,
            currencyDisplay,
          })
            .formatToParts(1)
            .find((part) => part.type === 'currency')?.value
          if (symbol && /^\p{Lu}+[$\u00a3\u00a5]$/u.test(symbol)) {
            written.add(symbol)
          }
        }
      }
    }
    expect(written.size).toBeGreaterThan(40)

    // Symbols whose letters also read as an amount. Refused on purpose.
    const refused = new Set(['B$', 'G$', 'L$', 'L\u00a3', 'T$', 'KA$'])
    // A symbol that fails here is new in the engine's locale data. Add
    // it to PREFIXED_SYMBOLS, or to the refused ones if its letters
    // could be a magnitude.
    const wrong = [...written].filter(
      (symbol) => readPastedAmount(`${symbol} 5`, 2).ok === refused.has(symbol)
    )
    expect(wrong).toEqual([])
  }, 60_000)

  it("takes the field's own asset code as a marker", () => {
    expect(readPastedAmount('480.50 ACUSD', 6, { currency: 'ACUSD' })).toEqual({
      ok: true,
      value: '480.50',
    })
    expect(readPastedAmount('2.5 acme', 6, { currency: 'ACME' })).toEqual({
      ok: true,
      value: '2.5',
    })
    expect(readPastedAmount('480.50 ACUSD', 6)).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  const compactLocales = [
    'en-US',
    'en-IN',
    'de-DE',
    'es-ES',
    'fr-FR',
    'it-IT',
    'pt-BR',
    'nl-NL',
    'sv-SE',
    'pl-PL',
    'ru-RU',
    'tr-TR',
    'hi-IN',
    'ja-JP',
    'ko-KR',
    'zh-CN',
  ]
  const compactStyles: Intl.NumberFormatOptions[] = [
    {},
    { compactDisplay: 'long' },
    { style: 'currency', currency: 'USD' },
    { style: 'currency', currency: 'EUR', currencyDisplay: 'code' },
  ]

  it('never reads a compact amount as a different one', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 16n }),
        fc.constantFrom(...compactLocales),
        fc.constantFrom(...compactStyles),
        (cents, locale, style) => {
          const digits = cents.toString().padStart(3, '0')
          const exact = `${digits.slice(0, -2)}.${digits.slice(-2)}`
          const parts = new Intl.NumberFormat(locale, {
            ...style,
            notation: 'compact',
            numberingSystem: 'latn',
          }).formatToParts(exact as Intl.StringNumericLiteral)
          const read = readPastedAmount(parts.map((p) => p.value).join(''), 2)
          if (parts.some((part) => part.type === 'compact')) {
            // A shortened amount is never read at all
            expect(read.ok).toBe(false)
          } else if (read.ok) {
            // A plain one is read as the number it shows
            const shown = parts
              .filter((p) =>
                ['integer', 'decimal', 'fraction'].includes(p.type)
              )
              .map((p) => (p.type === 'decimal' ? '.' : p.value))
              .join('')
            expect(read.value).toBe(shown)
          }
        }
      ),
      { numRuns: 2000 }
    )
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

  it('follows the locale for grouping and the decimal mark', () => {
    const value = '1234567.5'
    expect(
      formatAmount(value, { minDecimals: 2, locale: 'de-DE' })?.digits
    ).toBe('1.234.567,50')
    expect(
      formatAmount(value, { minDecimals: 2, locale: 'pt-PT' })?.digits
    ).toBe('1\u00a0234\u00a0567,50')
    // The digits stay 0 to 9, as in the amount field
    expect(
      formatAmount(value, { minDecimals: 2, locale: 'ar-EG' })?.digits
    ).toBe('1,234,567.50')
  })
})

describe('formatCompactAmount', () => {
  it.each([
    ['487', '487'],
    ['22344.63', '22.3K'],
    ['1200000', '1.2M'],
    ['999.5', '1K'],
    ['0.5', '1'],
    ['487.5', '488'],
    ['999.4', '999'],
    // Rounded once: whole units first made these 22.4K and 1M
    ['22349.99', '22.3K'],
    ['22350', '22.4K'],
    ['999949.50', '999.9K'],
    ['999950', '1M'],
    ['123456789012345678901234.567891', '123,456,789,012.3T'],
    // As a float this is 5,123,456.75T, which rounds up
    ['5123456749999999999', '5,123,456.7T'],
  ])('%s becomes %s', (value, digits) => {
    expect(formatCompactAmount(value)?.digits).toBe(digits)
  })

  it('reports no sign for a value that rounds to zero', () => {
    expect(formatCompactAmount('-0.4')?.sign).toBe(0)
    expect(formatCompactAmount('-0.5')?.sign).toBe(-1)
    expect(formatCompactAmount('-0')?.sign).toBe(0)
  })
})

describe('on an engine that reads decimal strings as floats', () => {
  // Intl before Intl.NumberFormat v3 turned a numeric string into a float
  function floatingIntl() {
    type Input = number | bigint | Intl.StringNumericLiteral
    const read = (value: Input) =>
      typeof value === 'string' ? Number(value) : value
    class FloatingNumberFormat extends Intl.NumberFormat {
      format(value: Input) {
        return super.format(read(value))
      }
      formatToParts(value?: Input) {
        return super.formatToParts(value === undefined ? value : read(value))
      }
    }
    return Object.create(Intl, {
      NumberFormat: { value: FloatingNumberFormat },
    })
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('formatCompactAmount rounds once with bigints only', async () => {
    vi.stubGlobal('Intl', floatingIntl())
    vi.resetModules()
    const { formatCompactAmount: compact } = await import('./amount')
    expect(compact('5123456749999999999')?.digits).toBe('5,123,456.7T')
    expect(compact('22344.63')?.digits).toBe('22.3K')
    expect(compact('999.5')?.digits).toBe('1K')
    expect(compact('487.5')?.digits).toBe('488')
    expect(compact('-0.4')?.sign).toBe(0)
    // Rounding to whole units first gave 22.4K, 1.1K and 1M
    expect(compact('22349.99')?.digits).toBe('22.3K')
    expect(compact('1049.50')?.digits).toBe('1K')
    expect(compact('999949.50')?.digits).toBe('999.9K')
  })

  it('formatCompactAmount shows what the exact path shows', async () => {
    // Whole units next to a tie of a short unit, where rounding twice
    // would show, or anywhere
    const whole = fc.oneof(
      fc
        .tuple(
          fc.integer({ min: 3, max: 17 }),
          fc.bigInt({ min: 1n, max: 9999n }),
          fc.constantFrom(-1n, 0n)
        )
        .map(([e, m, off]) => m * 5n * 10n ** BigInt(e - 2) + off),
      fc.bigInt({ min: 0n, max: 10n ** 18n })
    )
    const values = fc.sample(
      fc
        .tuple(whole, fc.stringMatching(/^\d{0,6}$/))
        .map(([units, fraction]) =>
          fraction ? `${units}.${fraction}` : `${units}`
        ),
      { numRuns: 3000, seed: 3 }
    )
    const exact = values.map((value) => formatCompactAmount(value)?.digits)
    vi.stubGlobal('Intl', floatingIntl())
    vi.resetModules()
    const { formatCompactAmount: compact } = await import('./amount')
    expect(values.map((value) => compact(value)?.digits)).toEqual(exact)
  })
})
