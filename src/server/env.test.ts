import { describe, expect, it } from 'vitest'

import { EnvError, isPlaceholder } from '~lib/env'

import { parseServerEnv, validateEnv } from './env'

describe('parseServerEnv', () => {
  it('applies defaults', () => {
    expect(parseServerEnv({})).toEqual({
      NODE_ENV: 'development',
      ANALYTICS_ENABLED: false,
    })
  })

  it('reads the analytics toggle', () => {
    expect(
      parseServerEnv({ ANALYTICS_ENABLED: 'true' }).ANALYTICS_ENABLED
    ).toBe(true)
  })

  it('treats an empty value as unset', () => {
    expect(parseServerEnv({ ANALYTICS_ENABLED: '' }).ANALYTICS_ENABLED).toBe(
      false
    )
  })

  it('names the variable without printing its value', () => {
    const attempt = () => parseServerEnv({ ANALYTICS_ENABLED: 'sometimes' })
    expect(attempt).toThrow(EnvError)
    expect(attempt).toThrow(/ANALYTICS_ENABLED/)
    expect(attempt).not.toThrow(/sometimes/)
  })
})

describe('validateEnv', () => {
  it('returns server and public settings together', () => {
    expect(
      validateEnv({
        NODE_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://starter.example.org',
      })
    ).toEqual({
      NODE_ENV: 'production',
      ANALYTICS_ENABLED: false,
      NEXT_PUBLIC_SITE_URL: 'https://starter.example.org',
    })
  })

  it('refuses placeholders in production and names them', () => {
    const attempt = () =>
      validateEnv({
        NODE_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://xxx.example.org',
      })
    expect(attempt).toThrow(EnvError)
    expect(attempt).toThrow(/NEXT_PUBLIC_SITE_URL/)
    expect(attempt).not.toThrow(/xxx/)
  })

  it('allows placeholders outside production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'development',
        NEXT_PUBLIC_SITE_URL: 'https://xxx.example.org',
      })
    ).not.toThrow()
  })

  it('rejects a site URL that is not a URL', () => {
    expect(() => validateEnv({ NEXT_PUBLIC_SITE_URL: 'starter' })).toThrow(
      /NEXT_PUBLIC_SITE_URL/
    )
  })
})

describe('isPlaceholder', () => {
  it.each([
    'xxx',
    'XXXX-XXXX',
    'https://xxx.example.org',
    'changeme',
    'change-me',
    'replace_me',
    '<your-api-key>',
    'your_api_key',
    'TODO',
  ])('flags %s', (value) => {
    expect(isPlaceholder(value)).toBe(true)
  })

  it.each([
    'https://starter.example.org',
    'k8Zq3vT1pW',
    'false',
    'exchange-memo',
    'boxxer',
  ])('accepts %s', (value) => {
    expect(isPlaceholder(value)).toBe(false)
  })
})
