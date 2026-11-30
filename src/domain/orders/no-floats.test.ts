import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Quantities, prices and amounts of an order are bigints. This reads the
// sources and fails on the usual ways a float slips in, as
// src/domain/money/no-floats.test.ts does for the money rules. The hash
// behind the simulated prices needs Math.imul, and that is allowed, and
// nothing else of Math is.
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
  ['Math, other than Math.imul', /\bMath\.(?!imul\b)/],
  ['unary plus on a value', /[=(,]\s*\+[a-zA-Z_]/],
  ['a decimal literal', /(?<![\w.'"`])\d+\.\d+(?![\w'"`])/],
]

describe('order sources', () => {
  it('finds the sources', () => {
    expect(sources).toContain('limits.ts')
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
    expect(math.test('Math.imul(a, b)')).toBe(false)
  })
})
