import { render, screen, within } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { PROVIDER_KINDS } from '~domain/providers/kinds'
import { siteConfig } from '~lib/site'

import {
  DATABASE_RULES,
  DECISIONS,
  ForEngineers,
  HARD_PROBLEMS,
  inRepo,
  LEDGER_DECISION,
  READ_FIRST,
  WhatItHandles,
} from './HowItIsBuilt'
import { NOBODY_NOTICES } from './NobodyNotices'

// Tests run from the root of the repository
const inRoot = (path: string) => join(process.cwd(), path)

describe('what it handles and the part for engineers, on the landing page', () => {
  it('sends each answer to a doc that is in the repository', () => {
    for (const { path } of HARD_PROBLEMS) {
      expect(existsSync(inRoot(path)), path).toBe(true)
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

  it('shows each problem on a card, with its answer and where to read on', () => {
    render(<WhatItHandles />)
    for (const { problem, answer, shows, path } of HARD_PROBLEMS) {
      const card = screen.getByText(problem).closest('div')!
      expect(within(card).getByText(answer)).toBeVisible()
      expect(within(card).getByText(shows.label)).toBeVisible()
      // Named with its problem, so a list of the page's links tells them apart
      expect(
        within(card).getByRole('link', { name: `How it works: ${problem}` })
      ).toHaveAttribute('href', inRepo(path))
    }
  })

  it('leads into the demo where there is one, since this part is not for engineers', () => {
    render(<WhatItHandles demo />)
    for (const { problem, see } of [...HARD_PROBLEMS, NOBODY_NOTICES]) {
      const link = screen.getByRole('link', {
        name: `See it in the demo: ${problem}`,
      })
      expect(link).toHaveAttribute(
        'href',
        see === 'tour' ? '/demo#tour' : `/demo?see=${see}`
      )
    }
    expect(screen.queryByRole('link', { name: /How it works/ })).toBeNull()
  })

  it('is short enough to scan: a line or two on each card', () => {
    for (const { problem, answer } of HARD_PROBLEMS) {
      expect(problem.length, problem).toBeLessThanOrEqual(35)
      expect(answer.length, problem).toBeLessThanOrEqual(75)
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
      "You don't know who is signing up",
      'A customer clicks twice',
      'The bank is down',
      'A withdrawal looks wrong',
      'Someone gets into an account',
      "Your books don't match the bank's",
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
  })

  it('names each rule with a link to its file, and shows the lines of one', () => {
    const { container } = render(<ForEngineers />)
    const shown = DATABASE_RULES.filter((item) => item.shown)
    expect(shown).toHaveLength(1)
    expect(
      [...container.querySelectorAll('code')].map((code) => code.textContent)
    ).toEqual([shown[0].code])
    for (const { rule, file } of DATABASE_RULES) {
      expect(screen.getByRole('link', { name: rule })).toHaveAttribute(
        'href',
        inRepo(file)
      )
    }
  })

  it('puts the choice of the ledger first, between two stores that are both there', () => {
    render(<ForEngineers />)
    for (const paragraph of LEDGER_DECISION.why) {
      expect(screen.getByText(paragraph)).toBeVisible()
    }
    for (const [name, path] of [
      ['How to choose', LEDGER_DECISION.choose],
      ['The TigerBeetle guide', LEDGER_DECISION.guide],
    ]) {
      expect(existsSync(inRoot(path)), path).toBe(true)
      expect(screen.getByRole('link', { name })).toHaveAttribute(
        'href',
        inRepo(path)
      )
    }
    // What the page says of the tests
    for (const path of [
      'src/server/ledger/postgres/index.ts',
      'src/server/ledger/tigerbeetle/index.ts',
      'test/contracts/ledger-store.ts',
      'src/server/ledger/tigerbeetle/killed-worker.integration.test.ts',
    ]) {
      expect(existsSync(inRoot(path)), path).toBe(true)
    }
  })

  it('gives each decision a card: the easy way, what happens here, and its record', () => {
    render(<ForEngineers />)
    for (const { title, easy, here, path } of DECISIONS) {
      const [file, anchor] = path.split('#')
      expect(existsSync(inRoot(file)), path).toBe(true)
      if (anchor) {
        // As GitHub names the anchor of a heading
        const anchors = readFileSync(inRoot(file), 'utf8')
          .split('\n')
          .filter((line) => /^#+ /.test(line))
          .map((line) =>
            line
              .replace(/^#+ /, '')
              .toLowerCase()
              .replace(/[^\w\- ]/g, '')
              .replace(/ /g, '-')
          )
        expect(anchors, path).toContain(anchor)
      }
      const card = screen.getByText(title).closest('div')!
      expect(within(card).getByText(easy)).toBeVisible()
      expect(within(card).getByText(here)).toBeVisible()
      expect(
        within(card).getByRole('link', { name: `The details: ${title}` })
      ).toHaveAttribute('href', inRepo(path))
      expect(title.length, title).toBeLessThanOrEqual(40)
      expect(easy.length, title).toBeLessThanOrEqual(80)
      expect(here.length, title).toBeLessThanOrEqual(120)
    }
  })

  it('sends an engineer to the five files the README names, in its order', () => {
    render(<ForEngineers />)
    const readme = readFileSync(inRoot('README.md'), 'utf8')
    const section = readme.slice(
      readme.indexOf('## Got ten minutes? Check these five files'),
      readme.indexOf('## What is in it')
    )
    const named = [...section.matchAll(/^\d\. \[[^\]]+\]\(([^)]+)\)/gm)]
    expect(named.map(([, path]) => path)).toEqual(
      READ_FIRST.map(({ path }) => path)
    )
    for (const { name, path, what } of READ_FIRST) {
      expect(existsSync(inRoot(path)), path).toBe(true)
      expect(path.endsWith(name), path).toBe(true)
      expect(screen.getByRole('link', { name })).toHaveAttribute(
        'href',
        inRepo(path)
      )
      expect(screen.getByText(what)).toBeVisible()
    }
    expect(existsSync(inRoot('docs/patterns.md'))).toBe(true)
  })

  it('counts the days and the kinds of vendor right', () => {
    expect(DECISIONS.some(({ here }) => here.includes('60 days'))).toBe(true)
    expect(readFileSync(inRoot('docs/flows/deposit.md'), 'utf8')).toMatch(
      /it is 60 days \(1440 hours\)/
    )
    render(<ForEngineers />)
    // The bank, identity checks and ten more
    expect(PROVIDER_KINDS).toHaveLength(12)
    expect(screen.getByText(/and ten more\s+vendors/)).toBeVisible()
    expect(
      readFileSync(inRoot('docs/adr/0011-mock-providers-by-default.md'), 'utf8')
    ).toMatch(/There are twelve kinds/)
  })
})
