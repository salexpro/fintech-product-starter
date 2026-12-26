import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { axisDollars, shortDollars } from './chart-words'

describe('the marks of a dollar axis', () => {
  it('are as short as all of them allow', () => {
    const onAxis = (...marks: string[]) =>
      marks.map((mark) => axisDollars(mark, marks))
    expect(onAxis('0', '5000', '10000')).toEqual(['$0', '$5K', '$10K'])
    expect(onAxis('126', '128')).toEqual(['$126', '$128'])
    expect(onAxis('18.50', '19.00')).toEqual(['$18.50', '$19.00'])
  })

  it('tell neighbours apart where one place would round them alike', () => {
    const marks = ['1300000', '1350000', '1400000']
    expect(marks.map((mark) => axisDollars(mark, marks))).toEqual([
      '$1.3M',
      '$1.35M',
      '$1.4M',
    ])
  })

  it('lose nothing, whatever the amount', () => {
    const sizes: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 }
    fc.assert(
      fc.property(
        fc.nat({ max: 9_999_999 }),
        fc.nat({ max: 5 }),
        (n, zeros) => {
          const value = n * 10 ** zeros
          const text = shortDollars(String(value)).replace(/[$,]/g, '')
          const size = sizes[text.at(-1)!] ?? 1
          expect(Math.round(parseFloat(text) * size)).toBe(value)
        }
      )
    )
  })
})
