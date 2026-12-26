import { describe, expect, it } from 'vitest'

import {
  API_KEY_OVERLAPS,
  apiKeyExpiryFrom,
  apiKeyStateOf,
  overlapEnd,
  splitKeyText,
} from './api-keys'

const now = new Date('2026-03-01T12:00:00.000Z')
const after = (ms: number) => new Date(now.getTime() + ms)

const key = {
  expiresAt: null as Date | null,
  revokedAt: null as Date | null,
}

describe('apiKeyStateOf', () => {
  it('is active until it expires or is revoked', () => {
    expect(apiKeyStateOf(key, now)).toBe('active')
    expect(apiKeyStateOf({ ...key, expiresAt: after(1) }, now)).toBe('active')
  })

  it('is expired from the moment it expires', () => {
    expect(apiKeyStateOf({ ...key, expiresAt: now }, now)).toBe('expired')
  })

  it('says revoked before expired, since a person did that', () => {
    expect(
      apiKeyStateOf({ expiresAt: after(-1), revokedAt: after(-2) }, now)
    ).toBe('revoked')
  })
})

describe('overlapEnd', () => {
  it('is null for no overlap, and a wait from now otherwise', () => {
    expect(overlapEnd('none', now)).toBeNull()
    expect(overlapEnd('1h', now)).toEqual(after(60 * 60_000))
    expect(overlapEnd('24h', now)).toEqual(after(24 * 60 * 60_000))
    expect(API_KEY_OVERLAPS).toEqual(['none', '1h', '24h'])
  })
})

describe('apiKeyExpiryFrom', () => {
  it('counts days from now, or never', () => {
    expect(apiKeyExpiryFrom(null, now)).toBeNull()
    expect(apiKeyExpiryFrom(30, now)).toEqual(after(30 * 24 * 60 * 60_000))
  })
})

describe('splitKeyText', () => {
  const prefix = 'ak_abcdefghij23'
  const secret = 'x'.repeat(43)

  it('reads the visible prefix and the secret apart', () => {
    expect(splitKeyText(`${prefix}_${secret}`)).toEqual({ prefix, secret })
  })

  it('keeps a secret that holds the separator whole', () => {
    const tricky = `${'x'.repeat(20)}_-_${'y'.repeat(20)}`
    expect(splitKeyText(`${prefix}_${tricky}`)).toEqual({
      prefix,
      secret: tricky,
    })
  })

  it.each([
    '',
    prefix,
    `${prefix}_short`,
    `AK_abcdefghij23_${secret}`,
    `ak_abc_${secret}`,
    `${prefix}_${secret}x`,
    ` ${prefix}_${secret}`,
    `${prefix}_${secret}\n`,
  ])('refuses %j', (text) => {
    expect(splitKeyText(text)).toBeNull()
  })
})
