import { createHmac } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  JOURNEY_COOKIE_SECONDS,
  journeyCallerOf,
  journeyCookie,
  journeyCookieName,
  journeyCookieValue,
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

/** The app's AUTH_SECRET, a plainly fake value. */
const FAKE_SECRET = 'a fake secret for the journey tests only'
const secret = vi.hoisted(() => ({ value: '' }))
vi.mock('~server/env', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/env')>()),
  authSecret: () => secret.value,
}))
secret.value = FAKE_SECRET

afterEach(() => {
  site.url = 'http://localhost:3000'
  secret.value = FAKE_SECRET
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
  const SIGNED_A = () => journeyCookieValue(ID_A)
  const SHAPE = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/

  it('holds the id and a signature only the server can make', () => {
    expect(SIGNED_A()).toMatch(SHAPE)
    expect(SIGNED_A().startsWith(`${ID_A}.`)).toBe(true)
    expect(SIGNED_A()).toBe(SIGNED_A())
    expect(journeyCookieValue(ID_B)).not.toBe(SIGNED_A())
  })

  it('is httpOnly, SameSite=Lax and long lived, and plain over HTTP', () => {
    expect(journeyCookie(ID_A)).toBe(
      `acme.demo_journey=${SIGNED_A()}; Path=/; Max-Age=${JOURNEY_COOKIE_SECONDS}; HttpOnly; SameSite=Lax`
    )
  })

  it('is Secure, with the __Host- prefix and no Domain, on HTTPS', () => {
    site.url = 'https://demo.example.org'
    expect(journeyCookieName()).toBe('__Host-acme.demo_journey')
    expect(journeyCookie(ID_A)).toBe(
      `__Host-acme.demo_journey=${SIGNED_A()}; Path=/; Max-Age=${JOURNEY_COOKIE_SECONDS}; HttpOnly; SameSite=Lax; Secure`
    )
    expect(journeyCookie(ID_A)).not.toMatch(/Domain=/i)
  })

  it('is read back from the browser among its other cookies', () => {
    expect(
      journeyIdOf(
        withCookie(`acme.session_token=x; acme.demo_journey=${SIGNED_A()}`)
      )
    ).toBe(ID_A)
  })

  it('reads as none when missing, or of a shape the server never sets', () => {
    expect(journeyIdOf(withCookie())).toBeNull()
    expect(journeyIdOf(withCookie('acme.demo_journey='))).toBeNull()
    expect(journeyIdOf(withCookie('acme.demo_journey=short'))).toBeNull()
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${SIGNED_A().slice(1)}%`))
    ).toBeNull()
    expect(
      journeyIdOf(withCookie(`other.demo_journey=${SIGNED_A()}`))
    ).toBeNull()
  })

  it('reads as none when it is not signed, or signed for another id', () => {
    // A well-shaped id alone, as a cookie the server never set
    expect(journeyIdOf(withCookie(`acme.demo_journey=${ID_A}`))).toBeNull()
    // The signature of another journey, with this id
    const signatureOfB = journeyCookieValue(ID_B).split('.')[1]
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${ID_A}.${signatureOfB}`))
    ).toBeNull()
    // One character of the signature changed
    const signature = SIGNED_A().split('.')[1]
    const changed = `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${ID_A}.${changed}`))
    ).toBeNull()
  })

  it('is signed with a key of its own, not with AUTH_SECRET itself', () => {
    const withTheSecret = createHmac('sha256', FAKE_SECRET)
      .update(ID_A)
      .digest('base64url')
    expect(SIGNED_A()).not.toBe(`${ID_A}.${withTheSecret}`)
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${ID_A}.${withTheSecret}`))
    ).toBeNull()
  })

  it('reads as none once AUTH_SECRET is replaced', () => {
    const before = SIGNED_A()
    secret.value = 'another fake secret, after a rotation'
    expect(journeyIdOf(withCookie(`acme.demo_journey=${before}`))).toBeNull()
    expect(
      journeyIdOf(withCookie(`acme.demo_journey=${journeyCookieValue(ID_A)}`))
    ).toBe(ID_A)
  })

  it('is read on HTTPS only under the name only this host can set', () => {
    site.url = 'https://demo.example.org'
    const value = SIGNED_A()
    // A plain one, or a __Secure- one, which a sibling subdomain can set
    // for the whole domain
    expect(journeyIdOf(withCookie(`acme.demo_journey=${value}`))).toBeNull()
    expect(
      journeyIdOf(withCookie(`__Secure-acme.demo_journey=${value}`))
    ).toBeNull()
    expect(journeyIdOf(withCookie(`__Host-acme.demo_journey=${value}`))).toBe(
      ID_A
    )
  })
})

describe('the caller of a request', () => {
  it('is nobody outside demo mode, whatever the browser sends', () => {
    expect(
      journeyCallerOf(
        withCookie(`acme.demo_journey=${journeyCookieValue(ID_A)}`),
        false
      )
    ).toBeNull()
  })

  it("is the hash of the browser's journey in demo mode, or none", () => {
    expect(
      journeyCallerOf(
        withCookie(`acme.demo_journey=${journeyCookieValue(ID_A)}`),
        true
      )
    ).toEqual({ journey: journeyHash(ID_A) })
    expect(journeyCallerOf(withCookie(), true)).toEqual({ journey: null })
    expect(
      journeyCallerOf(withCookie(`acme.demo_journey=${ID_A}`), true)
    ).toEqual({ journey: null })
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
