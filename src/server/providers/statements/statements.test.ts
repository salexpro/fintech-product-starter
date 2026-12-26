import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { PROVIDER_ADAPTERS } from '../kinds'
import { railsOutcomes } from '../rails'
import { statementOutcomes, statementsProvider } from './index'

describe('the statements provider', () => {
  it('has a factory for every adapter the kind lists', () => {
    expect(statementsProvider.kind).toBe('statements')
    expect(statementsProvider.adapters).toEqual(PROVIDER_ADAPTERS.statements)
  })

  it('keeps its endings apart from those of the rails and of screening', () => {
    const others = [...railsOutcomes.rules.map((rule) => rule.endsWith), '66']
    for (const { endsWith } of statementOutcomes.rules) {
      expect(others).not.toContain(endsWith)
      expect(endsWith).toHaveLength(2)
    }
  })

  it('documents every magic amount as the mock reads them', () => {
    const doc = readFileSync(
      new URL('../../../../docs/providers/statements.md', import.meta.url),
      'utf8'
    )
    const rows = doc
      .slice(doc.indexOf('### Magic amounts'))
      .split('\n')
      .filter((row) => /^\| `\d+` /.test(row))
      .map((row) =>
        row
          .slice(1, -1)
          .split('|')
          .map((cell) => cell.trim().replace(/^`|`$/g, ''))
      )
    expect(rows).toEqual(
      statementOutcomes.rules.map((rule) => [
        rule.endsWith,
        rule.outcome,
        rule.description,
      ])
    )
  })
})
