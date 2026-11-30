import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The amounts the transfer screens show and send are the strings the
// server and the amount field use. This reads the sources and fails on
// the usual ways a float slips in, as the balances components do.
const dir = fileURLToPath(new URL('.', import.meta.url))
const sources = readdirSync(dir).filter(
  (name) =>
    /\.tsx?$/.test(name) &&
    !/\.test\.tsx?$/.test(name) &&
    name !== 'test-helpers.tsx'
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
]

describe('the transfer components', () => {
  it('are found', () => {
    expect(sources).toEqual(
      expect.arrayContaining(['DepositForm.tsx', 'WithdrawForm.tsx'])
    )
  })

  it.each(sources)('%s never turns an amount into a number', (name) => {
    const code = withoutComments(readFileSync(`${dir}${name}`, 'utf8'))
    for (const [label, pattern] of banned) {
      expect(pattern.test(code), `${name} uses ${label}`).toBe(false)
    }
  })
})
