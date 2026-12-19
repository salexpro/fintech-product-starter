import { render, screen, within } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DATABASE_RULES,
  ForEngineers,
  HARD_PROBLEMS,
  inRepo,
  WhatItHandles,
} from './HowItIsBuilt'

// Tests run from the root of the repository
const inRoot = (path: string) => join(process.cwd(), path)

describe('what it handles and the part for engineers, on the landing page', () => {
  it('sends each answer to a doc that is in the repository', () => {
    for (const { problem, links } of HARD_PROBLEMS) {
      expect(links.length, problem).toBeGreaterThan(0)
      for (const { path } of links) {
        expect(existsSync(inRoot(path)), path).toBe(true)
      }
    }
  })

  it('shows only lines that stand in the file it names', () => {
    // The page shows them without the indent they have in their file
    const flush = (text: string) =>
      text
        .split('\n')
        .map((line) => line.trimStart())
        .join('\n')
    for (const { rule, file, code } of DATABASE_RULES) {
      expect(flush(readFileSync(inRoot(file), 'utf8')), rule).toContain(
        flush(code)
      )
    }
  })

  it('answers each problem in words for someone who does not read code', () => {
    // The plain part of the page: no name of a technique, a tool or a table
    const jargon =
      /idempoten|ledger|journal|outbox|postgres|openapi|contract|adapter|\bport\b|\bapi\b|index|transaction|step-up/i
    for (const { problem, answer } of HARD_PROBLEMS) {
      expect(`${problem} ${answer}`, problem).not.toMatch(jargon)
    }
  })

  it('lists every problem with its answer and its links', () => {
    render(<WhatItHandles />)
    for (const { problem, answer, links } of HARD_PROBLEMS) {
      const row = screen.getByText(problem).closest('div')!
      expect(within(row).getByText(answer)).toBeVisible()
      for (const { label, path } of links) {
        // Named with its problem, so a list of the page's links tells them apart
        expect(
          within(row).getByRole('link', { name: `${label}: ${problem}` })
        ).toHaveAttribute('href', inRepo(path))
      }
    }
  })

  it('gives every link a name of its own', () => {
    render(<WhatItHandles />)
    const names = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('aria-label') ?? link.textContent)
    expect(new Set(names).size).toBe(names.length)
  })

  it('claims a check on every change only for what CI checks', () => {
    const claim = 'A check on every change fails when the two disagree.'
    expect(HARD_PROBLEMS.some(({ answer }) => answer.includes(claim))).toBe(
      true
    )
    expect(readFileSync(inRoot('.github/workflows/ci.yml'), 'utf8')).toContain(
      'pnpm api:check'
    )
  })

  it('says that the database does not check everything, and where the list is', () => {
    render(<ForEngineers />)
    const heading = 'What the database does not check'
    expect(
      screen.getByRole('link', { name: 'what the database does not check' })
    ).toHaveAttribute(
      'href',
      `${inRepo('docs/ledger.md')}#what-the-database-does-not-check`
    )
    expect(readFileSync(inRoot('docs/ledger.md'), 'utf8')).toContain(
      `### ${heading}\n`
    )
    // The heading above the rules claims no more than that
    expect(
      screen.queryByRole('heading', { name: /whatever the app does/i })
    ).toBeNull()
  })

  it('shows each rule beside its lines and a link to their file', () => {
    render(<ForEngineers />)
    for (const { rule, file, code } of DATABASE_RULES) {
      const row = screen.getByText(rule).closest('li')!
      expect(row.querySelector('code')?.textContent).toBe(code)
      expect(
        within(row).getByRole('link', { name: file.split('/').at(-1) })
      ).toHaveAttribute('href', inRepo(file))
    }
  })
})
