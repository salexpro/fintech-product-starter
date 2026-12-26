import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { defineMagicAmounts, MagicAmountsError } from './magic'

const deposits = defineMagicAmounts([
  {
    endsWith: '13',
    outcome: 'returned',
    description: 'The bank returns the transfer before it settles',
  },
  {
    endsWith: '66',
    outcome: 'held',
    description: 'Screening holds the transfer for review',
  },
  {
    endsWith: '005',
    outcome: 'slow',
    description: 'Settles after three times the usual delay',
  },
])

describe('defineMagicAmounts', () => {
  it('names the outcome of an amount that ends in the digits', () => {
    expect(deposits.outcomeOf(100_13n)).toBe('returned')
    expect(deposits.outcomeOf(13n)).toBe('returned')
    expect(deposits.outcomeOf(9_999_66n)).toBe('held')
    expect(deposits.outcomeOf(1_005n)).toBe('slow')
  })

  it('leaves every other amount alone', () => {
    for (const amount of [100_00n, 1n, 130n, 6_600n, 0n, 1_050n]) {
      expect(deposits.outcomeOf(amount)).toBeNull()
    }
  })

  it('reads an amount shorter than the ending as if it had leading zeros', () => {
    expect(deposits.outcomeOf(5n)).toBe('slow')
    expect(deposits.outcomeOf(3n)).toBeNull()
  })

  it('looks at the size of a negative amount', () => {
    expect(deposits.outcomeOf(-100_13n)).toBe('returned')
  })

  it('works on amounts far past what a float holds', () => {
    expect(deposits.outcomeOf(9_007_199_254_740_993_000_013n)).toBe('returned')
    expect(deposits.outcomeOf(9_007_199_254_740_993_000_014n)).toBeNull()
  })

  it('types the outcome as the names that were declared', () => {
    const outcome: 'returned' | 'held' | 'slow' | null = deposits.outcomeOf(13n)
    expect(outcome).toBe('returned')
  })

  it('keeps its rules, and does not let a caller change them', () => {
    expect(deposits.rules.map((rule) => rule.endsWith)).toEqual([
      '13',
      '66',
      '005',
    ])
    expect(Object.isFrozen(deposits.rules)).toBe(true)
    expect(Object.isFrozen(deposits.rules[0])).toBe(true)
  })

  it('prints the table for the docs', () => {
    expect(deposits.toMarkdown()).toBe(
      [
        '| Amount ends in | Outcome | What happens |',
        '| --- | --- | --- |',
        '| `13` | `returned` | The bank returns the transfer before it settles |',
        '| `66` | `held` | Screening holds the transfer for review |',
        '| `005` | `slow` | Settles after three times the usual delay |',
      ].join('\n')
    )
  })

  it('keeps a pipe in a description from breaking the table', () => {
    const table = defineMagicAmounts([
      { endsWith: '01', outcome: 'a', description: 'Left | right' },
      { endsWith: '02', outcome: 'b', description: 'Left \\| right' },
    ]).toMarkdown()
    expect(table).toContain('| Left \\| right |')
    // A backslash that was there already does not free the pipe after it
    expect(table).toContain('| Left \\\\\\| right |')
  })

  it('accepts an empty table, which triggers nothing', () => {
    expect(defineMagicAmounts([]).outcomeOf(13n)).toBeNull()
  })

  it.each([
    ['an ending that is not digits', [{ endsWith: '1a' }]],
    ['an empty ending', [{ endsWith: '' }]],
    ['an ending with a decimal point', [{ endsWith: '.13' }]],
    ['an ending of nineteen digits', [{ endsWith: '1'.repeat(19) }]],
    ['the same ending twice', [{ endsWith: '13' }, { endsWith: '13' }]],
    [
      'an ending that is the tail of another',
      [{ endsWith: '13' }, { endsWith: '113' }],
    ],
    [
      'an ending whose tail was declared after it',
      [{ endsWith: '113' }, { endsWith: '13' }],
    ],
    ['a rule without an outcome', [{ endsWith: '13', outcome: '' }]],
    ['a rule without a description', [{ endsWith: '13', description: '' }]],
  ])('refuses %s', (_, rules) => {
    expect(() =>
      defineMagicAmounts(
        rules.map((rule) => ({
          outcome: 'x',
          description: 'Something happens',
          ...rule,
        }))
      )
    ).toThrow(MagicAmountsError)
  })

  it('gives an outcome exactly when the digits end in a declared ending', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 30n }), (amount) => {
        const digits = amount.toString().padStart(3, '0')
        const expected = digits.endsWith('13')
          ? 'returned'
          : digits.endsWith('66')
            ? 'held'
            : digits.endsWith('005')
              ? 'slow'
              : null
        expect(deposits.outcomeOf(amount)).toBe(expected)
      })
    )
  })
})
