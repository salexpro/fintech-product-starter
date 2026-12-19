import { render, screen, within } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DATABASE_RULES,
  HARD_PROBLEMS,
  HowItIsBuilt,
  inRepo,
} from './HowItIsBuilt'

// Tests run from the root of the repository
const inRoot = (path: string) => join(process.cwd(), path)

describe('how it is built, on the landing page', () => {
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

  it('lists every problem with its answer and its links', () => {
    render(<HowItIsBuilt />)
    for (const { problem, answer, links } of HARD_PROBLEMS) {
      const row = screen.getByText(problem).closest('div')!
      expect(within(row).getByText(answer)).toBeVisible()
      for (const { label, path } of links) {
        expect(within(row).getByRole('link', { name: label })).toHaveAttribute(
          'href',
          inRepo(path)
        )
      }
    }
  })

  it('shows each rule beside its lines and a link to their file', () => {
    render(<HowItIsBuilt />)
    for (const { rule, file, code } of DATABASE_RULES) {
      const row = screen.getByText(rule).closest('li')!
      expect(row.querySelector('code')?.textContent).toBe(code)
      expect(
        within(row).getByRole('link', { name: file.split('/').at(-1) })
      ).toHaveAttribute('href', inRepo(file))
    }
  })
})
