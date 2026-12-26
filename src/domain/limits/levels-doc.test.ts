import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { outOfDollars } from '../money/dollars'
import { LEVEL_LABELS, LEVEL_LIMITS, LIMIT_LEVELS } from './levels'

// The table of the levels in docs/limits.md, which a person reads before
// they change a number here.

const page = readFileSync(
  fileURLToPath(new URL('../../../docs/limits.md', import.meta.url)),
  'utf8'
)
const rows = page
  .split('\n')
  .filter((line) => line.startsWith('|'))
  .map((line) => line.split('|').slice(1, -1))
  .map((cells) => cells.map((cell) => cell.trim()))

const dollars = (sum: bigint) =>
  `$${(outOfDollars('USD', sum) / 100n).toLocaleString('en-US')}`

describe('the levels in docs/limits.md', () => {
  it.each(LIMIT_LEVELS)('has the limits of %s', (level) => {
    const { withdrawal, deposit } = LEVEL_LIMITS[level]
    expect(rows).toContainEqual([
      LEVEL_LABELS[level],
      dollars(withdrawal.day),
      dollars(withdrawal.month),
      dollars(deposit.day),
      dollars(deposit.month),
    ])
  })
})
