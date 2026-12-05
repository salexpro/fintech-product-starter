import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

import { isDemoMadeId } from './strangers'
import { WORLD_CUSTOMERS } from './world/cast'

// Who the demo made is read from the id's namespace, not from today's
// lists, so a persona or a customer of the world renamed by a later
// commit still counts as the demo's, and nobody else's id ever does.

describe('isDemoMadeId', () => {
  it('takes every persona and every customer of the world there is today', () => {
    for (const { id } of [...PERSONAS, ...WORLD_CUSTOMERS]) {
      expect(isDemoMadeId(id), id).toBe(true)
    }
  })

  it('takes one renamed later, by its namespace', () => {
    expect(isDemoMadeId('persona_casey_brook')).toBe(true)
    expect(isDemoMadeId('world_amara_okafor')).toBe(true)
  })

  it('takes a visitor as the demo makes one', () => {
    expect(isDemoMadeId(`visitor_${randomBytes(8).toString('hex')}`)).toBe(true)
  })

  // That no id Better Auth makes falls in a namespace is tested where
  // the library may be imported: src/server/auth/better-auth/demo-ids.test.ts

  it.each([
    // Hosted providers, with a prefix of their own
    'user_0000000000',
    'idp|0000000000000001',
    'oauth2|1000000000',
    // Close to a namespace, but not in it
    'persona_',
    'persona_Jordan_Lee',
    'persona-jordan-lee',
    'xpersona_jordan_lee',
    'persona_jordan_lee_1',
    'world_',
    'world_noor haddad',
    'visitor_4821',
    'visitor_000000000000000A',
    'visitor_00000000000000000',
    '',
  ])('refuses %j', (id) => {
    expect(isDemoMadeId(id)).toBe(false)
  })
})
