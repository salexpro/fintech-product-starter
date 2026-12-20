import { render, screen, within } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { permissionsFor } from '~domain/authz/permissions'
import { ROLES } from '~domain/authz/roles'
import { siteConfig } from '~lib/site'

import {
  inRepo,
  NOT_BUILT,
  NotBuiltYet,
  WhatWorksToday,
  WORKS_TODAY,
} from './Inventory'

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

describe('what works today, on the landing page', () => {
  it('is an index: a row an area, and each row leads somewhere that is there', () => {
    render(<WhatWorksToday />)
    for (const { name, what, link } of WORKS_TODAY) {
      const row = screen.getByText(name).closest('div')!
      expect(within(row).getByText(what)).toBeVisible()
      const anchor = within(row).getByRole('link', { name: link.label })
      if (link.path) {
        expect(existsSync(inRoot(link.path)), link.path).toBe(true)
        expect(anchor).toHaveAttribute('href', inRepo(link.path))
      } else {
        expect(anchor).toHaveAttribute('href', link.href)
      }
      // A folder of the repository is one that is there
      const folder = link.href?.split('/tree/main/')[1]
      if (folder) expect(existsSync(inRoot(folder)), folder).toBe(true)
    }
    // Short enough to read in one look
    expect(WORKS_TODAY.length).toBeLessThanOrEqual(8)
  })

  it('says who the console is for as the permissions have it: the three staff roles', () => {
    const consoleRoles = ROLES.filter((role) =>
      permissionsFor([role]).includes('ops:console:access')
    )
    expect(consoleRoles).toEqual(['ops_reviewer', 'ops_admin', 'auditor'])
    const row = WORKS_TODAY.find(({ name }) => name === 'Ops console')!
    expect(row.what).toMatch(/for three staff roles/)
    expect(row.what).not.toMatch(/four roles/)
  })

  it('leads from "The flows" to all of them, not to one', () => {
    const row = WORKS_TODAY.find(({ name }) => name === 'Product')!
    expect(row.link).toEqual({
      label: 'The flows',
      href: `${siteConfig.repoUrl}/tree/main/docs/flows`,
    })
  })

  it('lists what other systems get: keys, a partner API that only reads, and signed webhooks', () => {
    const integrations = WORKS_TODAY.find(
      ({ name }) => name === 'Integrations'
    )!
    expect(integrations.what).toMatch(/API keys with scopes/)
    expect(integrations.what).toMatch(/read-only partner API/)
    expect(integrations.what).toMatch(/Signed webhooks/)
    // No more than the code does: tries are on record, not every try
    expect(integrations.what).not.toMatch(/every try/)
    expect(integrations.link.path).toBe('docs/integrations.md')
  })

  it('points to sections the README has', () => {
    render(<WhatWorksToday />)
    expect(
      screen.getByRole('link', { name: 'The README has every pattern' })
    ).toHaveAttribute('href', `${siteConfig.repoUrl}#the-patterns`)
    expect(readme).toContain('\n## The patterns\n')
    expect(readme).toContain('\n## The checks every change passes\n')
    expect(
      WORKS_TODAY.some(
        ({ link }) =>
          link.href === `${siteConfig.repoUrl}#the-checks-every-change-passes`
      )
    ).toBe(true)
  })
})

describe('what is not built, on the landing page', () => {
  const section = readmeSection('Not built yet')
  const gaps = section
    .split('\n- ')
    .slice(1)
    .map((item) => item.replace(/\s+/g, ' ').trim())

  it('lists every gap the README lists, and no other', () => {
    expect(gaps.length).toBeGreaterThan(5)
    // Each of the README's gaps is one of the page's, and the other way round
    for (const gap of gaps) {
      expect(
        NOT_BUILT.filter(({ readme: opening }) => gap.startsWith(opening)),
        gap
      ).toHaveLength(1)
    }
    expect(NOT_BUILT).toHaveLength(gaps.length)
    // And each of the page's is one of the README's, and only one
    for (const { readme: opening } of NOT_BUILT) {
      expect(
        gaps.filter((gap) => gap.startsWith(opening)),
        opening
      ).toHaveLength(1)
    }
  })

  it('shows each one, and leads to the list in the README', () => {
    render(<NotBuiltYet />)
    for (const { gap } of NOT_BUILT) {
      expect(screen.getByText(`${gap}.`)).toBeVisible()
    }
    expect(
      screen.getByRole('link', { name: 'the README lists them' })
    ).toHaveAttribute('href', `${siteConfig.repoUrl}#not-built-yet`)
  })

  it('does not make the bigger ledger store sound like a must for any money product', () => {
    const tigerbeetle = NOT_BUILT.find(({ gap }) =>
      gap.includes('TigerBeetle')
    )!
    expect(tigerbeetle.detail).toMatch(/outgrows the Postgres ledger/)
    expect(tigerbeetle.detail).not.toMatch(/whose business is moving money/)
  })
})
