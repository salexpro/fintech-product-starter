import { fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { siteConfig } from '~lib/site'

import { NOT_BUILT, NotBuiltYet } from './Inventory'

// Tests run from the root of the repository
const inRoot = (path: string) => join(process.cwd(), path)
const readme = readFileSync(inRoot('README.md'), 'utf8')

/** The lines of one section of the README, from its heading to the next. */
function readmeSection(heading: string): string {
  const start = readme.indexOf(`\n## ${heading}\n`)
  expect(start, heading).toBeGreaterThan(-1)
  const rest = readme.slice(start + 1)
  const end = rest.slice(1).search(/\n(## |---\n)/)
  return end === -1 ? rest : rest.slice(0, end + 1)
}

describe('what is not built, on the landing page', () => {
  const section = readmeSection('Not built yet')
  const gaps = section
    .split('\n- ')
    .slice(1)
    .map((item) => item.replace(/\s+/g, ' ').trim())

  it('shows every gap the README lists, once, and none it does not', () => {
    const shown = NOT_BUILT.flatMap((group) => group.gaps)
    for (const { readme: opening } of shown) {
      expect(
        gaps.filter((gap) => gap.startsWith(opening)),
        opening
      ).toHaveLength(1)
    }
    const missing = gaps.filter(
      (gap) => !shown.some(({ readme: opening }) => gap.startsWith(opening))
    )
    expect(missing).toEqual([])
    expect(shown).toHaveLength(gaps.length)
  })

  it('shows each one with why it matters, and leads to the README for the details', () => {
    render(<NotBuiltYet />)
    for (const { title, gaps: items } of NOT_BUILT) {
      const group = screen
        .getByRole('heading', { level: 4, name: title })
        .closest('details')!
      // Closed, it names every gap. A closed group hides nothing it lacks
      const summary = group.querySelector('summary')!
      for (const { gap } of items) expect(summary).toHaveTextContent(gap)

      fireEvent.click(summary)
      group.open = true
      for (const { gap, why } of items) {
        const line = within(group).getByText(`${gap}.`).closest('li')!
        expect(line).toBeVisible()
        expect(line).toHaveTextContent(`${gap}. ${why}`)
        expect(why.length, gap).toBeLessThanOrEqual(120)
      }
    }
    expect(
      screen.getByRole('link', { name: 'The README has the details' })
    ).toHaveAttribute('href', `${siteConfig.repoUrl}#not-built-yet`)
  })

  it('says who can build them only where the author is named', () => {
    const { unmount } = render(<NotBuiltYet />)
    expect(screen.queryByText(/real launch\?/)).toBeNull()
    unmount()

    render(<NotBuiltYet offer />)
    expect(
      screen.getByRole('link', {
        name: `${siteConfig.author.name} can build them with you`,
      })
    ).toHaveAttribute('href', '#author')
  })
})
