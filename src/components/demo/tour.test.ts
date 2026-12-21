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

  it('goes deposit, share, conversion, withdrawal, review, release, Travel Rule, postings, webhook', () => {
    expect(TOUR.map((step) => [step.persona, step.href])).toEqual([
      ['jordan', '/app/deposit'],
      ['jordan', '/app/trade'],
      ['jordan', '/app/convert'],
      ['jordan', '/app/withdraw'],
      ['jordan', '/app/transfers'],
      ['riley', '/ops/holds'],
      ['riley', '/ops/travel-rule'],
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

  it('says where the withdrawal step finds its code, and every press it takes', () => {
    const withdraw = TOUR.find((step) => step.href === '/app/withdraw')!
    expect(withdraw.what).toMatch(/asks for a code/)
    expect(withdraw.what).toMatch(/demo authenticator/)
    expect(withdraw.what).toMatch(/Watched wallet/)
    // The form opens on a bank account, and the code is not sent until Verify
    expect(withdraw.what).toMatch(/To an address/)
    expect(withdraw.what).toMatch(/Use this code, then Verify/)
  })

  it('names what to enter at each step that asks for something, so nobody has to guess', () => {
    const what = (href: string) => TOUR.find((step) => step.href === href)!.what
    expect(what('/app/deposit')).toMatch(/200\.00 dollars/)
    expect(what('/app/trade')).toMatch(/one share of ACME/)
    expect(what('/app/convert')).toMatch(/30\.00 dollars/)
    expect(what('/app/withdraw')).toMatch(/25\.00 ACUSD/)
  })

  it('says of each wait that it is one, and how the page shows it ended', () => {
    const what = (href: string) => TOUR.find((step) => step.href === href)!.what
    expect(what('/app/deposit')).toMatch(/about 20 seconds/)
    expect(what('/app/convert')).toMatch(/about 20 seconds/)
    expect(what('/ops/transfers')).toMatch(/the page updates by itself/)
    expect(what('/ops/travel-rule')).toMatch(/satisfied .* about 20 seconds/)
  })

  it("leads to the visitor's own withdrawal and delivery, not to the newest on a shared demo", () => {
    const what = (href: string) => TOUR.find((step) => step.href === href)!.what
    expect(what('/ops/holds')).toMatch(/25\.00 ACUSD/)
    expect(what('/ops/integrations')).toMatch(/25\.00 ACUSD/)
    expect(what('/ops/integrations')).not.toMatch(/newest/)
  })

  it('says how long it takes, and not less than its steps and waits add up to', () => {
    const minutes = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 }
    const named = /^A (\w+)-minute tour$/.exec(TOUR_TITLE)?.[1] as
      keyof typeof minutes | undefined
    expect(named && minutes[named], TOUR_TITLE).toBeDefined()
    // Each wait the steps name, and about 25 seconds to read a step and
    // do it, as a first visit went
    const waits = TOUR.reduce(
      (total, step) =>
        total + (step.what.match(/about 20 seconds/g) ?? []).length,
      0
    )
    const seconds = waits * 20 + TOUR.length * 25
    expect(minutes[named!] * 60).toBeGreaterThanOrEqual(seconds)
  })

  it("tells the visitor's own hold from another visitor's of the same amount", () => {
    const riley = TOUR.find((step) => step.href === '/ops/holds')!
    // Every tour withdraws the same amount, so the amount is not enough
    expect(riley.what).toMatch(/made a moment ago/)
    expect(riley.what).toMatch(/cannot be released from your browser/)
  })
})
