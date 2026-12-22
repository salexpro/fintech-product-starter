import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { personaByKey } from '~domain/demo/personas'

import { landingFor } from './landing'
import { TOUR, TOUR_TITLE } from './tour'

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

describe('the tour on the demo page', () => {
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

  it('is one story in four steps: withdrawal, release, Travel Rule, postings', () => {
    expect(TOUR.map((step) => [step.persona, step.href])).toEqual([
      ['jordan', '/app/withdraw'],
      ['riley', '/ops/holds'],
      ['riley', '/ops/travel-rule'],
      ['riley', '/ops/transfers'],
    ])
  })

  it('is short enough to scan: a title and a few lines on each card', () => {
    for (const { title, what } of TOUR) {
      expect(title.length, title).toBeLessThanOrEqual(20)
      expect(what.split(' ').length, title).toBeLessThanOrEqual(25)
    }
  })

  it('says each step in plain sentences', () => {
    for (const { what } of TOUR) {
      expect(what).toMatch(/^[A-Z][^\n]*\.$/)
      expect(what).not.toMatch(/[–—]| - /)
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

  const what = (href: string) => TOUR.find((step) => step.href === href)!.what

  it('says what to enter, where the code is, and every press it takes', () => {
    const withdraw = what('/app/withdraw')
    // The form opens on a bank account, and the code is not sent until Verify
    expect(withdraw).toMatch(/To an address/)
    expect(withdraw).toMatch(/25\.00/)
    expect(withdraw).toMatch(/Watched wallet/)
    expect(withdraw).toMatch(/Use this code and Verify/)
  })

  it('says of each wait how long it is, and how the page shows it ended', () => {
    expect(what('/ops/travel-rule')).toMatch(/Satisfied within half a minute/)
    expect(what('/ops/transfers')).toMatch(/leaves, within half a minute/)
  })

  it("leads to the visitor's own withdrawal, not to any on a shared demo", () => {
    for (const step of TOUR.slice(1)) {
      expect(step.what, step.href).toMatch(/your 25\.00 ACUSD/)
    }
  })

  it('says how long it takes, and not less than its steps and waits add up to', () => {
    const minutes = { two: 2, three: 3, four: 4, five: 5, six: 6 }
    const named = /^A (\w+)-minute tour$/.exec(TOUR_TITLE)?.[1] as
      keyof typeof minutes | undefined
    expect(named && minutes[named], TOUR_TITLE).toBeDefined()
    // Each wait the steps name, and about 30 seconds to read a step and
    // do it. A first visit at reading pace took 2:39.
    const waits = TOUR.reduce(
      (total, step) =>
        total + (step.what.match(/within half a minute/g) ?? []).length,
      0
    )
    expect(waits).toBe(2)
    const seconds = waits * 30 + TOUR.length * 30
    expect(minutes[named!] * 60).toBeGreaterThanOrEqual(seconds)
  })

  it("tells the visitor's own hold from another visitor's of the same amount", () => {
    const riley = TOUR.find((step) => step.href === '/ops/holds')!
    // Every tour withdraws the same amount, so the amount is not enough
    expect(riley.what).toMatch(/near the end of the list/)
    expect(riley.what).toMatch(/only yours can be released from your browser/)
  })
})
