import { describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

import { firstNameOf, homeFor, landingFor, SIGNED_OUT_LINE } from './landing'

const roles = (key: string) => PERSONAS.find((p) => p.key === key)!.roles

describe('where a picked person lands', () => {
  it('is the app for a customer and the console for staff', () => {
    expect(homeFor(roles('jordan'))).toBe('/app')
    expect(homeFor(roles('sam'))).toBe('/app')
    expect(homeFor(roles('riley'))).toBe('/ops')
    expect(homeFor(roles('morgan'))).toBe('/ops')
    expect(homeFor(roles('avery'))).toBe('/ops')
    expect(homeFor([])).toBe('/app')
  })

  it('is where they were going, when they can see it', () => {
    expect(landingFor(roles('jordan'), '/app/transfers')).toBe('/app/transfers')
    expect(landingFor(roles('riley'), '/ops/holds')).toBe('/ops/holds')
    expect(landingFor(roles('avery'), '/ops/audit')).toBe('/ops/audit')
  })

  it('is their home when they cannot', () => {
    expect(landingFor(roles('jordan'), '/ops/holds')).toBe('/app')
    expect(landingFor(roles('riley'), '/app/withdraw')).toBe('/ops')
    expect(landingFor(roles('morgan'), null)).toBe('/ops')
  })
})

describe('the words of the demo page', () => {
  it('take the first name of a person', () => {
    expect(firstNameOf('Jordan Lee')).toBe('Jordan')
    expect(firstNameOf('Visitor 4821')).toBe('Visitor')
  })

  it('tell a signed-out visitor in one line that the demo starts fresh every night', () => {
    expect(SIGNED_OUT_LINE).toMatch(/starts fresh every night/)
    expect(SIGNED_OUT_LINE).not.toMatch(/\n/)
    expect(SIGNED_OUT_LINE).not.toMatch(/[–—]/)
  })
})
