import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { can, PERMISSIONS } from './permissions'
import { ROLES } from './roles'

// docs/ops.md has the matrix as a table, roles across the top. This
// keeps the table and the matrix the same.
const guide = readFileSync(
  new URL('../../../docs/ops.md', import.meta.url),
  'utf8'
)

// The table of the matrix only: a step-up scope further down can have
// the name of a permission
const rows = new Map(
  guide
    .slice(guide.indexOf('| Permission '), guide.indexOf('| Scope '))
    .split('\n')
    .filter((line) => /^\| `[a-z:-]+` +\|/.test(line))
    .map((line) => {
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim())
      return [cells[0].replaceAll('`', ''), cells.slice(1)] as const
    })
)

describe('the access table in docs/ops.md', () => {
  it('has a row for every permission', () => {
    for (const permission of PERMISSIONS) {
      expect(rows.has(permission), permission).toBe(true)
    }
  })

  it.each(PERMISSIONS)('says who holds %s, and why', (permission) => {
    const cells = rows.get(permission)!
    // Customer, Reviewer, Admin, Auditor, Why
    expect(cells.slice(0, ROLES.length)).toEqual(
      ROLES.map((role) => (can([role], permission) ? 'Yes' : 'No'))
    )
    expect(cells[ROLES.length].length).toBeGreaterThan(10)
  })
})
