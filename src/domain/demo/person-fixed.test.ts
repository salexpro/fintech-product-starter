import { describe, expect, it } from 'vitest'

import {
  DEMO_PERSON_FIXED_COPY,
  FREEZABLE_PERSONA_ID,
  isDemoPersonaId,
} from './person-fixed'
import { PERSONAS, personaByKey } from './personas'

describe('isDemoPersonaId', () => {
  it('knows every demo person, and nobody else', () => {
    for (const persona of PERSONAS)
      expect(isDemoPersonaId(persona.id)).toBe(true)
    for (const other of ['visitor_4821', 'user_1', '', 'persona_']) {
      expect(isDemoPersonaId(other)).toBe(false)
    }
  })
})

describe('the refusals', () => {
  it('are plain sentences, and the one about sign-in says how to try it', () => {
    for (const copy of Object.values(DEMO_PERSON_FIXED_COPY)) {
      expect(copy).toMatch(/\.$/)
      expect(copy).not.toMatch(/[–—]/)
    }
    expect(DEMO_PERSON_FIXED_COPY.signIn).toMatch(/start as a new customer/)
  })

  it('name the person whose account can be frozen instead', () => {
    const casey = personaByKey('casey')!
    expect(casey.id).toBe(FREEZABLE_PERSONA_ID)
    expect(DEMO_PERSON_FIXED_COPY.freeze).toContain(casey.name)
  })
})
