import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  JOURNEY_COOKIE_SECONDS,
  journeyCallerOf,
  journeyCookie,
  journeyCookieName,
  journeyHash,
  journeyIdOf,
  journeyRecordOf,
  newJourneyId,
} from './journeys'

const site = vi.hoisted(() => ({ url: 'http://localhost:3000' }))
vi.mock('~lib/site', () => ({
  siteConfig: {
    get url() {
      return site.url
    },
  },
}))

afterEach(() => {
  site.url = 'http://localhost:3000'
})

/** A request whose browser sends this Cookie header. */
const withCookie = (cookie?: string) =>
  new Request('http://localhost:3000/api/ops/v1/holds', {
    headers: cookie ? { cookie } : {},
  })

/** A journey id of the shape the server makes, plainly fake. */
const ID_A = 'a'.repeat(43)
const ID_B = 'b'.repeat(43)

describe('a journey id', () => {
  it('is 32 random bytes in base64url, new every time', () => {
    const ids = new Set(Array.from({ length: 20 }, () => newJourneyId()))
    expect(ids.size).toBe(20)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('is kept in the table as a hash, never as itself', () => {
    expect(journeyHash(ID_A)).toBe(journeyHash(ID_A))
    expect(journeyHash(ID_A)).not.toBe(journeyHash(ID_B))
    expect(journeyHash(ID_A)).not.toContain(ID_A)
    expect(journeyHash(ID_A)).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})

describe('the journey cookie', () => {
  it('is httpOnly, SameSite=Lax and long lived, and plain over HTTP', () => {
    expect(journeyCookie(ID_A)).toBe(
      `acme.demo_journey=${ID_A}; Path=/; Max-Age=${JOURNEY_COOKIE_SECONDS}; HttpOnly; SameSite=Lax`
    )
  })

  it('is Secure, with the __Secure- prefix, on HTTPS, as the session is', () => {
    site.url = 'https://demo.example.org'
    expect(journeyCookieName()).toBe('__Secure-acme.demo_journey')
    expect(journeyCookie(ID_A)).toBe(
      `__Secure-acme.demo_journey=${ID_A}; Path=/; Max-Age=${JOURNEY_COOKIE_SECONDS}; HttpOnly; SameSite=Lax; Secure`
    )
  })

  it('is read back from the browser among its other cookies', () => {
    expect(
      journeyIdOf(withCookie(`acme.session_token=x; acme.demo_journey=${ID_A}`))
    ).toBe(ID_A)
  })

  it('reads as none when missing, or of a shape the server never sets', () => {
    expect(journeyIdOf(withCookie())).toBeNull()
    expect(journeyIdOf(withCookie('acme.demo_journey='))).toBeNull()
    expect(journeyIdOf(withCookie('acme.demo_journey=short'))).toBeNull()
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${ID_A.slice(1)}%`))
    ).toBeNull()
    expect(journeyIdOf(withCookie(`other.demo_journey=${ID_A}`))).toBeNull()
  })

  it('is read on HTTPS only under the name only HTTPS can set', () => {
    site.url = 'https://demo.example.org'
    expect(journeyIdOf(withCookie(`acme.demo_journey=${ID_A}`))).toBeNull()
    expect(journeyIdOf(withCookie(`__Secure-acme.demo_journey=${ID_A}`))).toBe(
      ID_A
    )
  })
})

describe('the caller of a request', () => {
  it('is nobody outside demo mode, whatever the browser sends', () => {
    expect(
      journeyCallerOf(withCookie(`acme.demo_journey=${ID_A}`), false)
    ).toBeNull()
  })

  it("is the hash of the browser's journey in demo mode, or none", () => {
    expect(
      journeyCallerOf(withCookie(`acme.demo_journey=${ID_A}`), true)
    ).toEqual({ journey: journeyHash(ID_A) })
    expect(journeyCallerOf(withCookie(), true)).toEqual({ journey: null })
  })
})

describe('the records a journey is kept for', () => {
  it('are the kinds a customer write makes', () => {
    for (const type of ['transfer', 'order', 'conversion', 'kyc_application']) {
      expect(journeyRecordOf({ type, id: 'r1' })).toEqual({ type, id: 'r1' })
    }
  })

  it('are no other kind', () => {
    expect(journeyRecordOf({ type: 'destination', id: 'r1' })).toBeNull()
    expect(journeyRecordOf({ type: 'screening_hold', id: 'r1' })).toBeNull()
  })
})
