import { describe, expect, it, vi } from 'vitest'

import { EnvError, isPlaceholder } from '~lib/env'

import {
  authSecret,
  databaseUrl,
  isDatabaseConfigured,
  LOCAL_AUTH_SECRET,
  LOCAL_DATABASE_URL,
  parseServerEnv,
  STEP_UP_OFF_WARNING,
  validateEnv,
  validateEnvOrExit,
} from './env'

// Long enough to pass, and plainly not a real one
const configured = 'test-only-test-only-test-only-test-only'

// What a server with nothing set runs on
const defaults = {
  NODE_ENV: 'development',
  ANALYTICS_ENABLED: false,
  DATABASE_POOL_MAX: 5,
  AUTH_PROVIDER: 'better-auth',
  AUTH_SIGN_UP_ENABLED: false,
  STEP_UP_ENFORCEMENT: 'on',
  KYC_PROVIDER: 'mock',
  SCREENING_PROVIDER: 'mock',
  RAILS_PROVIDER: 'mock',
  CUSTODY_PROVIDER: 'mock',
  ISSUER_PROVIDER: 'mock',
  BROKER_PROVIDER: 'mock',
  MARKET_DATA_PROVIDER: 'mock',
  MOCK_SETTLE_SECONDS: 20,
  DESTINATION_COOL_OFF_HOURS: 24,
}

describe('parseServerEnv', () => {
  it('applies defaults', () => {
    expect(parseServerEnv({})).toEqual(defaults)
  })

  it('reads the auth provider and refuses one it does not know', () => {
    for (const provider of ['better-auth', 'auth0', 'clerk'] as const) {
      expect(parseServerEnv({ AUTH_PROVIDER: provider }).AUTH_PROVIDER).toBe(
        provider
      )
    }
    expect(() => parseServerEnv({ AUTH_PROVIDER: 'ldap' })).toThrow(
      /AUTH_PROVIDER/
    )
  })

  it('refuses a short auth secret without printing it', () => {
    const attempt = () => parseServerEnv({ AUTH_SECRET: 'hunter2hunter2' })
    expect(attempt).toThrow(/AUTH_SECRET: must be at least 32 characters/)
    expect(attempt).not.toThrow(/hunter2/)
    expect(parseServerEnv({ AUTH_SECRET: configured }).AUTH_SECRET).toBe(
      configured
    )
  })

  it('leaves the cron secret unset by default, which turns the cron routes off', () => {
    expect(parseServerEnv({}).CRON_SECRET).toBeUndefined()
    expect(parseServerEnv({ CRON_SECRET: '' }).CRON_SECRET).toBeUndefined()
  })

  it('reads a cron secret that can travel in a header', () => {
    const secret = 'test-only-cron-secret-0001'
    expect(parseServerEnv({ CRON_SECRET: secret }).CRON_SECRET).toBe(secret)
  })

  it('refuses a cron secret that is short or has spaces, without printing it', () => {
    for (const value of [
      'hunter2hunter2',
      'sixteen chars ok but spaced',
      'line-break-in-the-secret\n',
      ' leading-space-in-secret',
    ]) {
      const attempt = () => parseServerEnv({ CRON_SECRET: value })
      expect(attempt).toThrow(
        /CRON_SECRET: must be at least 16 characters, with no spaces/
      )
      expect(attempt).not.toThrow(/hunter2|sixteen|line-break|leading/)
    }
  })

  it('keeps sign-up off unless it is turned on', () => {
    expect(parseServerEnv({}).AUTH_SIGN_UP_ENABLED).toBe(false)
    expect(
      parseServerEnv({ AUTH_SIGN_UP_ENABLED: 'true' }).AUTH_SIGN_UP_ENABLED
    ).toBe(true)
    expect(() => parseServerEnv({ AUTH_SIGN_UP_ENABLED: 'yes' })).toThrow(
      /AUTH_SIGN_UP_ENABLED/
    )
  })

  it('enforces step-up unless the kill switch says off', () => {
    expect(parseServerEnv({}).STEP_UP_ENFORCEMENT).toBe('on')
    expect(
      parseServerEnv({ STEP_UP_ENFORCEMENT: 'off' }).STEP_UP_ENFORCEMENT
    ).toBe('off')
    // Anything unclear is an error, not "off"
    for (const value of ['false', '0', 'disabled', 'OFF']) {
      expect(() => parseServerEnv({ STEP_UP_ENFORCEMENT: value })).toThrow(
        /STEP_UP_ENFORCEMENT/
      )
    }
  })

  it('reads the commit hash and refuses anything else', () => {
    expect(
      parseServerEnv({ VERCEL_GIT_COMMIT_SHA: '355a482' }).VERCEL_GIT_COMMIT_SHA
    ).toBe('355a482')
    expect(() =>
      parseServerEnv({ VERCEL_GIT_COMMIT_SHA: 'main; rm -rf' })
    ).toThrow(/VERCEL_GIT_COMMIT_SHA/)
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

  it('reads the cool-off of a new withdrawal address, zero included', () => {
    for (const [value, hours] of [
      ['0', 0],
      ['48', 48],
    ] as const) {
      expect(
        parseServerEnv({ DESTINATION_COOL_OFF_HOURS: value })
          .DESTINATION_COOL_OFF_HOURS
      ).toBe(hours)
    }
    for (const value of ['-1', '721', '1.5', 'soon']) {
      expect(() =>
        parseServerEnv({ DESTINATION_COOL_OFF_HOURS: value })
      ).toThrow(/DESTINATION_COOL_OFF_HOURS: must be a whole number of hours/)
    }
  })

  it('reads how long a settled bank transfer is watched for a return, zero included', () => {
    // Unset, the return window takes the default of the rails adapter
    expect(parseServerEnv({}).BANK_RETURN_WINDOW_HOURS).toBeUndefined()
    for (const [value, hours] of [
      ['0', 0],
      ['1', 1],
      ['1440', 1440],
      [' 4320 ', 4320],
      // Only spaces: the long default, never zero
      ['  ', 1440],
    ] as const) {
      expect(
        parseServerEnv({ BANK_RETURN_WINDOW_HOURS: value })
          .BANK_RETURN_WINDOW_HOURS
      ).toBe(hours)
    }
    // Hexadecimal and exponents would read as a number and change the
    // watch without anyone meaning to
    for (const value of ['-1', '4321', '1.5', '0x18', '1e1', 'long']) {
      expect(() => parseServerEnv({ BANK_RETURN_WINDOW_HOURS: value })).toThrow(
        /BANK_RETURN_WINDOW_HOURS: must be a whole number of hours from 0 to 4320/
      )
    }
  })

  // Each whole-number setting, with its default, its range and the
  // words of its message
  const WHOLE_NUMBERS = [
    ['DATABASE_POOL_MAX', 5, 1, 50, 'must be a whole number from 1 to 50'],
    [
      'MOCK_SETTLE_SECONDS',
      20,
      0,
      3600,
      'must be a whole number from 0 to 3600',
    ],
    [
      'DESTINATION_COOL_OFF_HOURS',
      24,
      0,
      720,
      'must be a whole number of hours from 0 to 720',
    ],
  ] as const

  describe.each(WHOLE_NUMBERS)('%s', (name, fallback, min, max, message) => {
    const read = (value: string) =>
      parseServerEnv({ [name]: value })[name] as number

    it('treats blank as unset and keeps the default', () => {
      // Whitespace used to read as 0, which turned the cool-off off
      for (const value of [' ', '\t', '  \n', '']) {
        expect(read(value)).toBe(fallback)
      }
    })

    it('reads plain digits, with the space around them trimmed', () => {
      expect(read(String(min))).toBe(min)
      expect(read(String(max))).toBe(max)
      expect(read(` ${max} `)).toBe(max)
    })

    it('refuses anything but plain digits within range, naming only the variable', () => {
      for (const value of [
        '0x18',
        '1e1',
        '+5',
        '-0',
        '5.0',
        '1_000',
        'Infinity',
        String(min - 1),
        String(max + 1),
        '99999999999999999999999',
      ]) {
        const attempt = () => read(value)
        expect(attempt, value).toThrow(`${name}: ${message}`)
      }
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
      ...defaults,
      NODE_ENV: 'production',
      NEXT_PUBLIC_SITE_URL: 'https://starter.example.org',
    })
  })

  it('starts in production with no database and no auth secret', () => {
    // The marketing site runs before the database exists
    expect(() => validateEnv({ NODE_ENV: 'production' })).not.toThrow()
  })

  it('refuses a database without an auth secret in production', () => {
    const attempt = () =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/app',
      })
    expect(attempt).toThrow(/DATABASE_URL is set but AUTH_SECRET is not/)
    expect(attempt).not.toThrow(/s3cret/)
  })

  it('accepts a database and an auth secret in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/app',
        AUTH_SECRET: configured,
      })
    ).not.toThrow()
  })

  it('does not ask another provider for the Better Auth secret', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/app',
        AUTH_PROVIDER: 'auth0',
      })
    ).not.toThrow()
  })

  it('refuses the development auth secret in production', () => {
    const attempt = () =>
      validateEnv({ NODE_ENV: 'production', AUTH_SECRET: LOCAL_AUTH_SECRET })
    expect(attempt).toThrow(/AUTH_SECRET is the public development value/)
    expect(attempt).not.toThrow(new RegExp(LOCAL_AUTH_SECRET))
  })

  it('refuses a pool of one where there is a database, and says why', () => {
    const attempt = () => validateEnv({ DATABASE_POOL_MAX: '1' })
    expect(attempt).toThrow(EnvError)
    expect(attempt).toThrow(
      /DATABASE_POOL_MAX is 1, and the app needs at least 2/
    )
    expect(() => validateEnv({ DATABASE_POOL_MAX: '2' })).not.toThrow()
  })

  it('lets a pool of one be on a deployment without a database', () => {
    // Nothing connects, so there is nothing to wait for
    expect(() =>
      validateEnv({ NODE_ENV: 'production', DATABASE_POOL_MAX: '1' })
    ).not.toThrow()
  })

  it('refuses a placeholder cron secret in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        CRON_SECRET: '<your-cron-secret-here>',
      })
    ).toThrow(/CRON_SECRET still looks like a placeholder/)
  })

  it('refuses a placeholder auth secret in production', () => {
    const attempt = () =>
      validateEnv({
        NODE_ENV: 'production',
        AUTH_SECRET: 'changeme-changeme-changeme-changeme',
      })
    expect(attempt).toThrow(/AUTH_SECRET still looks like a placeholder/)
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

describe('validateEnvOrExit', () => {
  it('starts quietly with step-up on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    validateEnvOrExit({})
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('says so at boot when the step-up kill switch is on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    validateEnvOrExit({ STEP_UP_ENFORCEMENT: 'off' })
    expect(warn).toHaveBeenCalledExactlyOnceWith(STEP_UP_OFF_WARNING)
    warn.mockRestore()
  })

  it('prints the reason and stops on a bad setting', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)
    validateEnvOrExit({ AUTH_PROVIDER: 'ldap' })
    expect(error.mock.calls[0][0]).toMatch(/AUTH_PROVIDER/)
    expect(exit).toHaveBeenCalledWith(1)
    error.mockRestore()
    exit.mockRestore()
  })
})

describe('isDatabaseConfigured', () => {
  it('is true outside production, where the local database is the default', () => {
    expect(isDatabaseConfigured(parseServerEnv({}))).toBe(true)
    expect(isDatabaseConfigured(parseServerEnv({ NODE_ENV: 'test' }))).toBe(
      true
    )
  })

  it('follows DATABASE_URL in production', () => {
    expect(
      isDatabaseConfigured(parseServerEnv({ NODE_ENV: 'production' }))
    ).toBe(false)
    expect(
      isDatabaseConfigured(
        parseServerEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/app',
        })
      )
    ).toBe(true)
  })
})

describe('authSecret', () => {
  it('returns the configured secret', () => {
    expect(authSecret(parseServerEnv({ AUTH_SECRET: configured }))).toBe(
      configured
    )
  })

  it('falls back to the development value outside production', () => {
    expect(authSecret(parseServerEnv({}))).toBe(LOCAL_AUTH_SECRET)
    expect(LOCAL_AUTH_SECRET.length).toBeGreaterThanOrEqual(32)
  })

  it('never guesses in production', () => {
    expect(() =>
      authSecret(parseServerEnv({ NODE_ENV: 'production' }))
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
