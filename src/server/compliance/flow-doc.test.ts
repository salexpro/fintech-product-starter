import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The sequence diagram in docs/flows/screening-holds.md draws the order
// of checkScreening in ./check.ts. These tests read its lines, so the
// drawing cannot drift from the code on the points that matter: an
// earlier hold answers first and is not screened again, and every
// other movement goes to the provider, house rule or not.

const doc = readFileSync(
  new URL('../../../docs/flows/screening-holds.md', import.meta.url),
  'utf8'
)

/** The lines of the first sequence diagram, trimmed. */
const diagram = (() => {
  const start = doc.indexOf('```mermaid\nsequenceDiagram')
  const end = doc.indexOf('```', start + 3)
  return doc
    .slice(start, end)
    .split('\n')
    .map((line) => line.trim())
})()

const indexOf = (test: (line: string) => boolean, what: string) => {
  const index = diagram.findIndex(test)
  expect(index, what).toBeGreaterThan(-1)
  return index
}

const isAskingProvider = (line: string) => line.startsWith('S->>P:')
const isAnswer = (line: string) => /^S-->>T: (clear|hold)\b/.test(line)

/** Where the diagram looks for an earlier hold, applies the rules and asks. */
function landmarks() {
  const earlier = indexOf(
    (line) => /^alt .*earlier hold/i.test(line),
    'a branch for an earlier hold'
  )
  // The branch of the earlier hold ends at the else that follows it
  const earlierEnds =
    earlier + diagram.slice(earlier).findIndex((line) => /^else\b/.test(line))
  const houseRules = indexOf(
    (line) => line.startsWith('S->>S:') && /house rules/i.test(line),
    'the house rules'
  )
  const provider = indexOf(isAskingProvider, 'the call to the provider')
  return { earlier, earlierEnds, houseRules, provider }
}

describe('the diagram of the screening holds flow', () => {
  it('answers with an earlier hold first, and does not screen it again', () => {
    const { earlier, earlierEnds, houseRules } = landmarks()
    expect(earlierEnds).toBeGreaterThan(earlier)
    const branch = diagram.slice(earlier + 1, earlierEnds)
    expect(branch.some((line) => line.startsWith('S-->>T:'))).toBe(true)
    expect(branch.some((line) => line.includes('->>P'))).toBe(false)
    expect(earlier).toBeLessThan(houseRules)
  })

  it('asks the provider once, after the house rules, whatever they found', () => {
    const { houseRules, provider } = landmarks()
    expect(diagram.filter(isAskingProvider)).toHaveLength(1)
    expect(houseRules).toBeLessThan(provider)
    // No branch between the rules and the call could skip it
    expect(
      diagram
        .slice(houseRules + 1, provider)
        .some((line) => /^(alt|else|opt)\b/.test(line))
    ).toBe(false)
  })

  it('clears or holds only after the provider answered, outside an earlier hold', () => {
    const { earlierEnds, provider } = landmarks()
    const answers = diagram
      .map((line, index) => ({ line, index }))
      .filter(({ line, index }) => isAnswer(line) && index > earlierEnds)
    expect(answers.map(({ line }) => line.split(':')[1].trim())).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^clear/),
        expect.stringMatching(/^hold/),
      ])
    )
    for (const { index } of answers) expect(index).toBeGreaterThan(provider)
  })
})
