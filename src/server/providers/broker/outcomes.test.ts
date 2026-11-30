import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { brokerOutcomes } from './outcomes'

/** The rows of a Markdown table, cell by cell, without the padding. */
const rowsOf = (markdown: string) =>
  markdown
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|[\s|:-]+\|$/.test(line))
    .map((line) =>
      line
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim())
    )

describe('the magic quantities of the mock broker', () => {
  it('are the table in docs/providers/broker.md', () => {
    const doc = readFileSync(
      new URL('../../../../docs/providers/broker.md', import.meta.url),
      'utf8'
    )
    const section = doc.split('### Magic quantities')[1]?.split('\n## ')[0]
    expect(rowsOf(section ?? '')).toEqual(rowsOf(brokerOutcomes.toMarkdown()))
  })
})
