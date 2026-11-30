import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { PROVIDER_ADAPTERS } from '../kinds'
import { custodyOutcomes, custodyProvider } from './index'

/** The rows of the first Markdown table after a heading, as trimmed cells. */
function tableAfter(markdown: string, heading: string): string[][] {
  const lines = markdown.slice(markdown.indexOf(heading)).split('\n')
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
  return rows.slice(2)
}

const unquote = (cell: string) => cell.replace(/^`|`$/g, '')

describe('the custody provider', () => {
  it('has a factory for every adapter the kind lists', () => {
    expect(custodyProvider.kind).toBe('custody')
    expect(custodyProvider.adapters).toEqual(PROVIDER_ADAPTERS.custody)
  })

  it('leaves amounts ending in .66 to screening', () => {
    expect(custodyOutcomes.outcomeOf(120_660000n)).toBeNull()
    expect(custodyOutcomes.outcomeOf(25_130000n)).toBe('failed')
    // Only the digits of whole cents count: .1300 is not .13
    expect(custodyOutcomes.outcomeOf(25_013000n)).toBeNull()
  })

  it('documents every magic amount in docs/providers/custody.md, as the mock reads them', () => {
    const doc = readFileSync(
      new URL('../../../../docs/providers/custody.md', import.meta.url),
      'utf8'
    )
    expect(
      tableAfter(doc, '### Magic amounts').map(
        ([ending, outcome, description]) => ({
          endsWith: unquote(ending),
          outcome: unquote(outcome),
          description,
        })
      )
    ).toEqual(custodyOutcomes.rules.map((rule) => ({ ...rule })))
  })
})
