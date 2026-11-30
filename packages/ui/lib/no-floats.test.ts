/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Amount code must not put a value through the number type. Like the
// test in src/domain/money, this reads the sources and fails on the
// usual ways a float slips in.
const sources = ['lib/amount.ts', 'AmountInput/AmountInput.tsx'].map(
  (name): [string, string] => [
    name,
    readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'),
  ]
)

// Math on lengths, indexes and counts of decimals. Those are whole
// numbers, never an amount. Each must still be in the code.
const allowed = [
  'Math.max(0, maxDecimals)',
  "Math.max(body.lastIndexOf('.'), body.lastIndexOf(','))",
  'Math.max(left.fraction.length, right.fraction.length)',
  'Math.min(after.length, before.length)',
  'Math.max(0, outcome.value.length - (value.length - edit.end))',
]

const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

// A quoted string, such as the class name "gap-1.5", is not a number
const withoutStrings = (code: string) =>
  code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")

const withoutAllowed = (code: string) =>
  allowed.reduce((rest, use) => rest.split(use).join(''), code)

const banned: [string, RegExp][] = [
  ['Number()', /\bNumber\s*\(/],
  ['parseFloat', /\bparseFloat\b/],
  ['parseInt', /\bparseInt\b/],
  ['toFixed', /\.toFixed\b/],
  ['Math', /\bMath\./],
  ['unary plus on a value', /[=(,]\s*\+[a-zA-Z_]/],
  ['a decimal literal', /(?<![\w.'"`])\d+\.\d+(?![\w'"`])/],
]

describe('amount sources in the kit', () => {
  it('finds the sources', () => {
    for (const [name, code] of sources) {
      expect(code.length, name).toBeGreaterThan(0)
    }
  })

  it('still has each use of Math it allows', () => {
    const code = sources.map(([, source]) => source).join('\n')
    for (const use of allowed) {
      expect(code.includes(use), use).toBe(true)
    }
  })

  it.each(sources)('%s uses no floats', (name, source) => {
    const code = withoutStrings(withoutAllowed(withoutComments(source)))
    for (const [label, pattern] of banned) {
      expect(pattern.test(code), `${name} uses ${label}`).toBe(false)
    }
  })
})
