import { describe, expect, it } from 'vitest'

import type { AuthAdapter, PasskeyAuth } from './adapter'
import { requirePasskeys } from './passkey-route'

const passkeys = {} as PasskeyAuth
const authWith = (value: PasskeyAuth | null) =>
  ({ passkeys: value }) as AuthAdapter

describe('requirePasskeys', () => {
  it('gives the passkeys to a person in a session', () => {
    expect(requirePasskeys(authWith(passkeys), 'session')).toBe(passkeys)
  })

  it('refuses an API key, which nobody sits behind', () => {
    expect(() => requirePasskeys(authWith(passkeys), 'api_key')).toThrow(
      expect.objectContaining({ status: 400, code: 'STEP_UP_NOT_SUPPORTED' })
    )
  })

  it('refuses when the provider keeps passkeys itself', () => {
    expect(() => requirePasskeys(authWith(null), 'session')).toThrow(
      expect.objectContaining({ status: 400, code: 'STEP_UP_NOT_SUPPORTED' })
    )
  })
})
