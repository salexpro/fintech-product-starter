import { describe, expect, it } from 'vitest'

import type { BetterAuth } from '~server/auth/better-auth/auth'

import { isVisitorId, visitorPassword } from './visitor'

/** Just what visitorPassword reads of an instance: its secret. */
const withSecret = (secret: string) =>
  ({ $context: Promise.resolve({ secret }) }) as unknown as BetterAuth

describe("a visitor's password", () => {
  const auth = withSecret('a-secret-for-this-test-only-0000000000')

  it('is the same for the same visitor, so the server can give it again', async () => {
    expect(await visitorPassword(auth, 'visitor_0f3a9c2b11d4e5f6')).toBe(
      await visitorPassword(auth, 'visitor_0f3a9c2b11d4e5f6')
    )
  })

  it('differs from one visitor to the next, and with another secret', async () => {
    const one = await visitorPassword(auth, 'visitor_0f3a9c2b11d4e5f6')
    expect(await visitorPassword(auth, 'visitor_1f3a9c2b11d4e5f6')).not.toBe(
      one
    )
    expect(
      await visitorPassword(
        withSecret('another-secret-for-this-test-only-000'),
        'visitor_0f3a9c2b11d4e5f6'
      )
    ).not.toBe(one)
  })

  it('is long enough for Better Auth, and holds neither the id nor the secret', async () => {
    const password = await visitorPassword(auth, 'visitor_0f3a9c2b11d4e5f6')
    expect(password.length).toBeGreaterThanOrEqual(32)
    expect(password).not.toContain('visitor')
    expect(password).not.toContain('secret')
  })
})

describe('isVisitorId', () => {
  it('knows a visitor who started as a new customer, and nobody else', () => {
    expect(isVisitorId('visitor_0f3a9c2b11d4e5f6')).toBe(true)
    for (const id of [
      'persona_jordan_lee',
      'visitor_',
      'user_1',
      'visitor_x',
    ]) {
      expect(isVisitorId(id)).toBe(false)
    }
  })
})
