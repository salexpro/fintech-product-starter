import { describe, expect, it } from 'vitest'

import { AFTER_SIGN_IN, safeNextPath, SIGN_IN_PATH } from './paths'
import { hasSessionCookie, SESSION_COOKIE_NAMES } from './session-cookie'

describe('safeNextPath', () => {
  it('accepts a path inside the product or the ops console', () => {
    for (const path of [
      '/app',
      '/app/settings/security',
      '/ops',
      '/ops/users',
    ]) {
      expect(safeNextPath(path)).toBe(path)
    }
  })

  it.each([
    null,
    undefined,
    '',
    '/',
    '/sign-in',
    '/api/v1/me',
    '/application',
    'https://attacker.example.org/app',
    '//attacker.example.org/app',
    '/app//attacker.example.org',
    '/app/../api/v1/me',
    '/app?next=https://attacker.example.org',
    '/app\\attacker.example.org',
    'javascript:alert(1)',
  ])('falls back to the app for %j', (next) => {
    expect(safeNextPath(next)).toBe('/app')
  })
})

describe('the sign-in paths', () => {
  it('are outside the areas that need a session', () => {
    expect(SIGN_IN_PATH).toBe('/sign-in')
    expect(safeNextPath(SIGN_IN_PATH)).toBe(AFTER_SIGN_IN)
  })
})

describe('hasSessionCookie', () => {
  it('finds the cookie by either of its names', () => {
    for (const name of SESSION_COOKIE_NAMES) {
      expect(hasSessionCookie({ has: (asked) => asked === name })).toBe(true)
    }
    expect(hasSessionCookie({ has: () => false })).toBe(false)
  })
})
