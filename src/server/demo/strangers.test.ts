import { randomBytes, randomInt } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

import { isDemoMadeId } from './strangers'
import { WORLD_CUSTOMERS } from './world/cast'

// Who the demo made is read from the id's namespace, not from today's
// lists, so a persona or a customer of the world renamed by a later
// commit still counts as the demo's, and nobody else's id ever does.

/** An id as Better Auth makes one: 32 letters and digits. */
function betterAuthId(): string {
  const alphabet =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  return Array.from({ length: 32 }, () => alphabet[randomInt(62)]).join('')
}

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

  it('never takes an id the identity library makes', () => {
    for (let i = 0; i < 2_000; i += 1) {
      expect(isDemoMadeId(betterAuthId())).toBe(false)
    }
  })

  it.each([
    // Hosted providers
    'user_2abcDEF123',
    'auth0|0123456789abcdef',
    'google-oauth2|1234567890',
    // Close to a namespace, but not in it
    'persona_',
    'persona_Jordan_Lee',
    'persona-jordan-lee',
    'xpersona_jordan_lee',
    'persona_jordan_lee_1',
    'world_',
    'world_noor haddad',
    'visitor_4821',
    'visitor_0123456789ABCDEF',
    'visitor_0123456789abcdef0',
    '',
  ])('refuses %j', (id) => {
    expect(isDemoMadeId(id)).toBe(false)
  })
})
