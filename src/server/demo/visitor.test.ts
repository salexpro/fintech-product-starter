import { describe, expect, it } from 'vitest'

import type { BetterAuth } from '~server/auth/better-auth/auth'

import { isVisitorId, visitorPassword } from './visitor'

/** Just what visitorPassword reads of an instance: its secret. */
const withSecret = (secret: string) =>
  ({ $context: Promise.resolve({ secret }) }) as unknown as BetterAuth

// Plainly made up, and low in entropy: these are inputs, not secrets
const SECRET_ONE = 'test-secret-one'
const SECRET_TWO = 'test-secret-two'
const VISITOR_ONE = 'visitor_0000000000000001'
const VISITOR_TWO = 'visitor_0000000000000002'

describe("a visitor's password", () => {
  const auth = withSecret(SECRET_ONE)

  it('is the same for the same visitor, so the server can give it again', async () => {
    expect(await visitorPassword(auth, VISITOR_ONE)).toBe(
      await visitorPassword(withSecret(SECRET_ONE), VISITOR_ONE)
    )
  })

  it('differs from one visitor to the next, and with another secret', async () => {
    const one = await visitorPassword(auth, VISITOR_ONE)
    expect(await visitorPassword(auth, VISITOR_TWO)).not.toBe(one)
    expect(await visitorPassword(withSecret(SECRET_TWO), VISITOR_ONE)).not.toBe(
      one
    )
  })

  it('is 43 characters of the URL-safe alphabet, long enough for Better Auth', async () => {
    for (const secret of [SECRET_ONE, SECRET_TWO]) {
      for (const visitor of [VISITOR_ONE, VISITOR_TWO]) {
        const password = await visitorPassword(withSecret(secret), visitor)
        // 32 bytes of a SHA-256 HMAC, in base64url with no padding
        expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/)
      }
    }
  })

  it('holds neither the id nor the secret', async () => {
    const password = await visitorPassword(auth, VISITOR_ONE)
    expect(password).not.toContain('visitor')
    expect(password).not.toContain('0000000000000001')
    expect(password).not.toContain('secret')
  })
})

describe('isVisitorId', () => {
  it.each([VISITOR_ONE, VISITOR_TWO, 'visitor_000000000000000a'])(
    'knows %s, a visitor who started as a new customer',
    (id) => {
      expect(isVisitorId(id)).toBe(true)
    }
  )

  it.each([
    'persona_jordan_lee',
    'world_noor_haddad',
    'visitor_',
    'visitor_x',
    'user_1',
    // Fifteen digits, and seventeen
    'visitor_000000000000001',
    'visitor_00000000000000001',
    // Not lowercase hex
    'visitor_000000000000000A',
    'visitor_000000000000000g',
    'visitor-0000000000000001',
  ])('knows %s is not one', (id) => {
    expect(isVisitorId(id)).toBe(false)
  })
})
