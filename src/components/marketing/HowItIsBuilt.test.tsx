import { render, screen, within } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { siteConfig } from '~lib/site'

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

  it('gives engineers the way to the repository, and the licence, in their own part', () => {
    render(<ForEngineers />)
    expect(
      screen.getByRole('link', { name: 'View on GitHub' })
    ).toHaveAttribute('href', siteConfig.repoUrl)
    expect(screen.getByText(/MIT licensed: clone it/)).toBeVisible()
  })

  it('keeps the plain part to what a customer or the money can go through', () => {
    expect(HARD_PROBLEMS.map(({ problem }) => problem)).toEqual([
      'A customer clicks twice, or a request is sent again',
      'The bank is down, or answers late',
      "Your books and the bank's do not agree",
      'A withdrawal looks wrong',
      'Someone else gets into a signed-in account',
      'One employee could move money alone',
    ])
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

  it('names each rule with a link to its file, and shows the lines of one', () => {
    render(<ForEngineers />)
    expect(DATABASE_RULES.filter(({ shown }) => shown)).toHaveLength(1)
    for (const { rule, file, code, shown } of DATABASE_RULES) {
      const row = screen.getByText(rule).closest('li')!
      expect(row.querySelector('code')?.textContent).toBe(
        shown ? code : undefined
      )
      expect(
        within(row).getByRole('link', { name: file.split('/').at(-1) })
      ).toHaveAttribute('href', inRepo(file))
    }
  })
})
