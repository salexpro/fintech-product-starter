import { describe, expect, it } from 'vitest'

import { EnvError, isPlaceholder } from '~lib/env'

import {
  databaseUrl,
  LOCAL_DATABASE_URL,
  parseServerEnv,
  validateEnv,
} from './env'

describe('parseServerEnv', () => {
  it('applies defaults', () => {
    expect(parseServerEnv({})).toEqual({
      NODE_ENV: 'development',
      ANALYTICS_ENABLED: false,
      DATABASE_POOL_MAX: 5,
    })
  })

  it('accepts a postgres connection string', () => {
    for (const url of [
      'postgres://app:s3cret@db.internal:5432/app',
      'postgresql://app:s3cret@db.internal/app?sslmode=require',
    ]) {
      expect(parseServerEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url)
    }
  })

  it('refuses a database URL of another kind without printing it', () => {
    for (const url of ['mysql://app:s3cret@db/app', 'db.internal:5432']) {
      const attempt = () => parseServerEnv({ DATABASE_URL: url })
      expect(attempt).toThrow(/DATABASE_URL: must be a postgres/)
      expect(attempt).not.toThrow(/s3cret|db\.internal/)
    }
  })

  it('reads the pool size and refuses one out of range', () => {
    expect(parseServerEnv({ DATABASE_POOL_MAX: '10' }).DATABASE_POOL_MAX).toBe(
      10
    )
    for (const value of ['0', '51', '2.5', 'many']) {
      expect(() => parseServerEnv({ DATABASE_POOL_MAX: value })).toThrow(
        /DATABASE_POOL_MAX: must be a whole number/
      )
    }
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
      DATABASE_POOL_MAX: 5,
      NEXT_PUBLIC_SITE_URL: 'https://starter.example.org',
    })
  })

  it('refuses a placeholder database URL in production', () => {
    for (const url of [
      'postgres://user:changeme@localhost:5432/app',
      'postgres://<user>:<password>@host/db',
      'postgres://app:xxx@host/db',
    ]) {
      const attempt = () =>
        validateEnv({ NODE_ENV: 'production', DATABASE_URL: url })
      expect(attempt).toThrow(/DATABASE_URL still looks like a placeholder/)
      expect(attempt).not.toThrow(/changeme|password|xxx/)
    }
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

describe('databaseUrl', () => {
  it('returns the configured database', () => {
    const url = 'postgres://app:s3cret@db.internal:5432/app'
    expect(databaseUrl(parseServerEnv({ DATABASE_URL: url }))).toBe(url)
  })

  it('falls back to the local database outside production', () => {
    expect(databaseUrl(parseServerEnv({}))).toBe(LOCAL_DATABASE_URL)
    expect(databaseUrl(parseServerEnv({ NODE_ENV: 'test' }))).toBe(
      LOCAL_DATABASE_URL
    )
  })

  it('never guesses in production', () => {
    expect(() =>
      databaseUrl(parseServerEnv({ NODE_ENV: 'production' }))
    ).toThrow(EnvError)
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
