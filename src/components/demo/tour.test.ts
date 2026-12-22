import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { personaByKey } from '~domain/demo/personas'
import { DEMO_SECOND_APPROVAL_FROM } from '~domain/demo/second-approval'

import { landingFor } from './landing'
import { MORE_TO_TRY, TOUR, TOUR_TITLE } from './tour'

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

  it('says each step in plain sentences', () => {
    for (const { what } of [...TOUR, ...MORE_TO_TRY]) {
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
    expect(withdraw).toMatch(/asks for a code/)
    expect(withdraw).toMatch(/Use this code, then Verify/)
  })

  it('says what to do when an earlier visitor spent the ACUSD, on that step only', () => {
    expect(
      TOUR.filter((step) => step.ifShort).map((step) => step.href)
    ).toEqual(['/app/withdraw'])
    expect(TOUR[0].ifShort).toMatch(
      /^If Jordan has less than 25\.00 ACUSD left, .*30\.00 dollars/
    )
  })

  it('says of each wait how long it is, and how the page shows it ended', () => {
    expect(what('/ops/travel-rule')).toMatch(/Satisfied .* half a minute/)
    expect(what('/ops/transfers')).toMatch(/leaves, within half a minute/)
    expect(what('/ops/transfers')).toMatch(/The page updates by itself/)
  })

  it("leads to the visitor's own withdrawal, not to any on a shared demo", () => {
    for (const step of TOUR.slice(1)) {
      expect(step.what, step.href).toMatch(/your (hold of )?25\.00 ACUSD/)
    }
  })

  it('says how long it takes, and not less than its steps and waits add up to', () => {
    const minutes = { two: 2, three: 3, four: 4, five: 5, six: 6 }
    const named = /^A (\w+)-minute tour$/.exec(TOUR_TITLE)?.[1] as
      keyof typeof minutes | undefined
    expect(named && minutes[named], TOUR_TITLE).toBeDefined()
    // Each wait the steps name, and about 30 seconds to read a step and
    // do it. A first visit at reading pace took 2:39. `ifShort` is not
    // counted: only a visitor who finds the ACUSD spent does it.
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
    expect(riley.what).toMatch(/made a moment ago/)
    expect(riley.what).toMatch(/cannot be released from your browser/)
  })
})

describe('more to try, under the tour', () => {
  it('goes from the bank to the webhook, and says who does each', () => {
    expect(
      MORE_TO_TRY.map((item) => [
        item.who,
        item.as,
        ...item.links.map((link) => link.href),
      ])
    ).toEqual([
      ['Morgan', 'morgan', '/ops/reconciliation'],
      ['Jordan, Riley and Morgan', 'jordan', '/app/withdraw'],
      ['You, then Riley', 'new_business', '/app/business'],
      ['Jordan', 'jordan', '/app/deposit', '/app/trade', '/app/convert'],
      ['Morgan', 'morgan', '/ops/integrations'],
    ])
  })

  it('links to pages that exist, for a person who can open them', () => {
    for (const { as, links } of MORE_TO_TRY) {
      const roles =
        as === 'new_business'
          ? (['customer'] as const)
          : personaByKey(as)!.roles
      for (const { href } of links) {
        expect(pages).toContain(href)
        expect(landingFor(roles, href)).toBe(href)
      }
    }
  })

  it('names the amount that takes two people, as the demo sets it', () => {
    expect(MORE_TO_TRY[1].what).toContain(
      `From ${DEMO_SECOND_APPROVAL_FROM} on`
    )
  })

  it('says that the breaks are shared, and may be settled already', () => {
    expect(MORE_TO_TRY[0].what).toMatch(/Another visitor may have settled them/)
  })
})
