import { describe, expect, it } from 'vitest'

import { ROLES } from '~domain/authz/roles'

import { PERSONA_KEYS, PERSONAS, personaByKey } from './personas'

describe('the personas', () => {
  it('are the six of the demo, at least one for each role, in the order of their keys', () => {
    expect(PERSONAS.map((persona) => persona.key)).toEqual([...PERSONA_KEYS])
    expect(PERSONAS.map((persona) => [persona.name, persona.roles])).toEqual([
      ['Jordan Lee', ['customer']],
      ['Sam Patel', ['customer']],
      ['Dana Ortiz', ['customer']],
      ['Riley Chen', ['ops_reviewer']],
      ['Morgan Diaz', ['ops_admin']],
      ['Avery Kim', ['auditor']],
    ])
    expect(new Set(PERSONAS.flatMap((persona) => persona.roles))).toEqual(
      new Set(ROLES)
    )
  })

  it('have ids and addresses of their own, which cannot belong to anyone', () => {
    expect(new Set(PERSONAS.map((persona) => persona.id)).size).toBe(6)
    expect(new Set(PERSONAS.map((persona) => persona.email)).size).toBe(6)
    for (const persona of PERSONAS) {
      expect(persona.id).toBe(
        `persona_${persona.name.toLowerCase().replace(' ', '_')}`
      )
      expect(persona.email).toMatch(/^[a-z]+\.[a-z]+@example\.org$/)
    }
  })

  it('start verified only as a customer', () => {
    for (const persona of PERSONAS.filter((persona) => persona.verified)) {
      expect(persona.roles).toContain('customer')
    }
  })

  it('each say in one short sentence what a visitor finds', () => {
    for (const persona of PERSONAS) {
      expect(persona.startsWith, persona.key).toMatch(/^[A-Z][^\n]*\.$/)
      expect(persona.startsWith.length, persona.key).toBeLessThanOrEqual(100)
      // One sentence: no full stop before the last
      expect(persona.startsWith.slice(0, -1), persona.key).not.toMatch(/\./)
      // Plain prose: no dashes of any length between words
      expect(persona.startsWith, persona.key).not.toMatch(/[\u2013\u2014]| - /)
    }
  })

  it('hold no credentials: those stay on the server', () => {
    for (const persona of PERSONAS) {
      expect(Object.keys(persona).sort()).toEqual(
        [
          'about',
          'authenticator',
          'business',
          'email',
          'id',
          'key',
          'name',
          'roles',
          'startsWith',
          'verified',
        ].sort()
      )
    }
  })
})

describe('personaByKey', () => {
  it('finds a persona by its short name', () => {
    for (const persona of PERSONAS) {
      expect(personaByKey(persona.key)).toBe(persona)
    }
  })

  it('finds nobody for any other value', () => {
    for (const key of [
      '',
      'Jordan',
      'jordan ',
      'persona_jordan_lee',
      'admin',
    ]) {
      expect(personaByKey(key)).toBeUndefined()
    }
  })
})
