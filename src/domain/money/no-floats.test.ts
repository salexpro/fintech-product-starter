import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Money code must not touch the number type for a value. This reads the
// sources and fails on the usual ways a float slips in.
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

describe('money sources', () => {
  it('finds the sources', () => {
    expect(sources).toContain('decimal.ts')
    expect(sources).toContain('format.ts')
  })

  it.each(sources)('%s uses no floats', (name) => {
    const code = withoutComments(readFileSync(`${dir}${name}`, 'utf8'))
    for (const [label, pattern] of banned) {
      expect(pattern.test(code), `${name} uses ${label}`).toBe(false)
    }
  })
})
