import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The amount of a conversion is a bigint count of cents. This reads the
// sources and fails on the usual ways a float slips in, as
// src/domain/money/no-floats.test.ts does for the money rules.
const dir = fileURLToPath(new URL('.', import.meta.url))
const sources = readdirSync(dir).filter(
  (name) => name.endsWith('.ts') && !name.endsWith('.test.ts')
)

const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const banned: [string, RegExp][] = [
  ['Number()', /\bNumber\s*\(/],
  ['parseFloat', /\bparseFloat\b/],
  ['parseInt', /\bparseInt\b/],
  ['toFixed', /\.toFixed\b/],
  ['Math', /\bMath\./],
  ['unary plus on a value', /[=(,]\s*\+[a-zA-Z_]/],
  ['a decimal literal', /(?<![\w.'"`])\d+\.\d+(?![\w'"`])/],
]

describe('conversion sources', () => {
  it('finds the sources', () => {
    expect(sources).toContain('conversion.ts')
  })

  it.each(sources)('%s uses no floats', (name) => {
    const code = withoutComments(readFileSync(`${dir}${name}`, 'utf8'))
    for (const [label, pattern] of banned) {
      expect(pattern.test(code), `${name} uses ${label}`).toBe(false)
    }
  })

  it('catches what it is there to catch', () => {
    const [, math] = banned.find(([label]) => label.startsWith('Math'))!
    expect(math.test('Math.random()')).toBe(true)
    expect(math.test('Math.floor(price)')).toBe(true)
    expect(math.test('Math.imul(a, b)')).toBe(true)
  })
})
