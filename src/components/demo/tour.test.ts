import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { personaByKey } from '~domain/demo/personas'

import { landingFor } from './landing'
import { TOUR } from './tour'

const appDir = fileURLToPath(new URL('../../app', import.meta.url))

/** Every page path there is, with route groups such as (customer) left out. */
function pagePaths(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return pagePaths(path)
    if (entry.name !== 'page.tsx') return []
    const segments = relative(appDir, dir)
      .split(sep)
      .filter((segment) => segment && !/^\(.*\)$/.test(segment))
    return [`/${segments.join('/')}`]
  })
}

const pages = pagePaths(appDir)

describe('the one-minute tour', () => {
  it('finds the pages there are', () => {
    expect(pages).toContain('/demo')
    expect(pages).toContain('/app')
    expect(existsSync(join(appDir, '(demo)', 'demo', 'page.tsx'))).toBe(true)
  })

  it.each(TOUR.map((step) => [step.href, step] as const))(
    'links %s to a page that exists, for a person who can open it',
    (href, step) => {
      expect(pages).toContain(href)
      const persona = personaByKey(step.persona)!
      expect(landingFor(persona.roles, href)).toBe(href)
    }
  )

  it('goes deposit, share, conversion, withdrawal, review, release, postings, webhook', () => {
    expect(TOUR.map((step) => [step.persona, step.href])).toEqual([
      ['jordan', '/app/deposit'],
      ['jordan', '/app/trade'],
      ['jordan', '/app/convert'],
      ['jordan', '/app/withdraw'],
      ['jordan', '/app/transfers'],
      ['riley', '/ops/holds'],
      ['riley', '/ops/transfers'],
      ['morgan', '/ops/integrations'],
    ])
  })

  it('says each step in plain sentences', () => {
    for (const step of TOUR) {
      expect(step.what, step.href).toMatch(/^[A-Z][^\n]*\.$/)
      expect(step.what, step.href).not.toMatch(/[–—]| - /)
    }
  })

  it('never asks anyone to set up an authenticator, which the personas keep as they are', () => {
    for (const step of TOUR) {
      expect(step.what, step.href).not.toMatch(
        /set up|settings\/security|onboarding/i
      )
      expect(step.persona, step.href).not.toBe('sam')
    }
  })

  it('says where the withdrawal step finds its code', () => {
    const withdraw = TOUR.find((step) => step.href === '/app/withdraw')!
    expect(withdraw.what).toMatch(/asks for a code/)
    expect(withdraw.what).toMatch(/demo authenticator/)
    expect(withdraw.what).toMatch(/Watched wallet/)
  })
})
