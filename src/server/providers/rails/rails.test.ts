import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { PROVIDER_ADAPTERS } from '../kinds'
import { railsOutcomes, railsProvider } from './index'

/** The rows of the first Markdown table after a heading, as trimmed cells. */
function tableAfter(markdown: string, heading: string): string[][] {
  const start = markdown.indexOf(heading)
  expect(start, `${heading} is in the doc`).toBeGreaterThan(-1)
  const lines = markdown.slice(start).split('\n')
  const first = lines.findIndex((line) => line.startsWith('|'))
  const rows: string[][] = []
  for (const line of lines.slice(first)) {
    if (!line.startsWith('|')) break
    rows.push(
      line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim())
    )
  }
  // Without the header and the line under it
  return rows.slice(2)
}

const unquote = (cell: string) => cell.replace(/^`|`$/g, '')

describe('the rails provider', () => {
  it('has a factory for every adapter the kind lists', () => {
    expect(railsProvider.kind).toBe('rails')
    expect(railsProvider.adapters).toEqual(PROVIDER_ADAPTERS.rails)
  })

  it('leaves cents ending in 66 to screening', () => {
    for (const rule of railsOutcomes.rules) {
      expect(rule.endsWith.endsWith('66')).toBe(false)
      expect('66'.endsWith(rule.endsWith)).toBe(false)
    }
    expect(railsOutcomes.outcomeOf(120_66n)).toBeNull()
  })

  it('documents every magic amount in docs/providers/rails.md, as the mock reads them', () => {
    const doc = readFileSync(
      new URL('../../../../docs/providers/rails.md', import.meta.url),
      'utf8'
    )
    const rows = tableAfter(doc, '### Magic amounts')
    expect(
      rows.map(([ending, outcome, description]) => ({
        endsWith: unquote(ending),
        outcome: unquote(outcome),
        description,
      }))
    ).toEqual(railsOutcomes.rules.map((rule) => ({ ...rule })))
  })
})
