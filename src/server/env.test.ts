import { describe, expect, it, vi } from 'vitest'

import { EnvError, isPlaceholder } from '~lib/env'

import {
  authSecret,
  databaseUrl,
  demoModeProblems,
  isDatabaseConfigured,
  LOCAL_AUTH_SECRET,
  LOCAL_DATABASE_URL,
  parseServerEnv,
  NO_MAIL_WARNING,
  NOBODY_TOLD_WARNING,
  STEP_UP_OFF_WARNING,
  tigerBeetleSettings,
  validateEnv,
  validateEnvOrExit,
  type ServerEnv,
} from './env'

/**
 * The message `attempt` throws, to check what it leaves out. Fails the
 * test when nothing is thrown, where `expect(attempt).not.toThrow(re)`
 * would pass.
 */
function thrownMessage(attempt: () => unknown): string {
  try {
    attempt()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('Expected a throw, and nothing was thrown')
}

// Long enough to pass, and plainly not a real one
const configured = 'test-only-test-only-test-only-test-only'

// What a server with nothing set runs on
const defaults = {
  NODE_ENV: 'development',
  ANALYTICS_ENABLED: false,
  DATABASE_POOL_MAX: 5,
  LEDGER_STORE: 'postgres',
  AUTH_PROVIDER: 'better-auth',
  AUTH_SIGN_UP_ENABLED: false,
  STEP_UP_ENFORCEMENT: 'on',
  KYC_PROVIDER: 'mock',
  KYB_PROVIDER: 'mock',
  SCREENING_PROVIDER: 'mock',
  RAILS_PROVIDER: 'mock',
  CUSTODY_PROVIDER: 'mock',
  ISSUER_PROVIDER: 'mock',
  BROKER_PROVIDER: 'mock',
  MARKET_DATA_PROVIDER: 'mock',
  STATEMENTS_PROVIDER: 'mock',
  TRAVEL_RULE_PROVIDER: 'mock',
  ALERTS_PROVIDER: 'mock',
  EMAIL_PROVIDER: 'mock',
  SCHEDULE_LATE_AFTER_MINUTES: 45,
  MOCK_SETTLE_SECONDS: 20,
  DESTINATION_COOL_OFF_HOURS: 24,
  DEPOSIT_HOLD_DAYS: 5,
  RECOVERY_HOLD_HOURS: 24,
  BENEFICIAL_OWNER_THRESHOLD_BPS: 2500,
  KYB_RETENTION_DAYS: 1827,
  TRAVEL_RULE_EXCHANGE_FROM: 0,
  TRAVEL_RULE_CONTROL_FROM: 1000,
  TRAVEL_RULE_ANSWER_HOURS: 24,
  TRAVEL_RULE_RETENTION_DAYS: 1827,
  DEMO_MODE: 'off',
}

describe('parseServerEnv', () => {
  it('applies defaults', () => {
    expect(parseServerEnv({})).toEqual(defaults)
  })

  it('takes an ownership threshold up to 25% and no higher', () => {
    const threshold = (value: string) =>
      parseServerEnv({ BENEFICIAL_OWNER_THRESHOLD_BPS: value })
        .BENEFICIAL_OWNER_THRESHOLD_BPS
    expect(threshold('1000')).toBe(1000)
    expect(threshold('2500')).toBe(2500)
    for (const value of ['2501', '0', '25%']) {
      expect(() => threshold(value)).toThrow(
        /BENEFICIAL_OWNER_THRESHOLD_BPS: must be a whole number from 1 to 2500/
      )
    }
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
    expect(thrownMessage(attempt)).not.toMatch(/hunter2/)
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
      expect(thrownMessage(attempt)).not.toMatch(
        /hunter2|sixteen|line-break|leading/
      )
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

  it('keeps demo mode off unless it is turned on', () => {
    expect(parseServerEnv({}).DEMO_MODE).toBe('off')
    expect(parseServerEnv({ DEMO_MODE: 'on' }).DEMO_MODE).toBe('on')
    expect(parseServerEnv({ DEMO_MODE: 'off' }).DEMO_MODE).toBe('off')
    // Anything unclear is an error, not a guess either way
    for (const value of ['true', '1', 'yes', 'ON', 'demo']) {
      expect(() => parseServerEnv({ DEMO_MODE: value })).toThrow(/DEMO_MODE/)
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
      expect(thrownMessage(attempt)).not.toMatch(/s3cret|db\.internal/)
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
    [
      'DEPOSIT_HOLD_DAYS',
      5,
      0,
      90,
      'must be a whole number of days from 0 to 90',
    ],
    [
      'RECOVERY_HOLD_HOURS',
      24,
      1,
      720,
      'must be a whole number of hours from 1 to 720',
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
    expect(thrownMessage(attempt)).not.toMatch(/sometimes/)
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
    expect(thrownMessage(attempt)).not.toMatch(/s3cret/)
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
    expect(thrownMessage(attempt)).not.toMatch(new RegExp(LOCAL_AUTH_SECRET))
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
      expect(thrownMessage(attempt)).not.toMatch(/changeme|password|xxx/)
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
    expect(thrownMessage(attempt)).not.toMatch(/xxx/)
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

describe('the ledger store', () => {
  const tigerBeetle = {
    LEDGER_STORE: 'tigerbeetle',
    TIGERBEETLE_ADDRESSES: '10.0.0.7:3001,10.0.0.8:3001,[fd00::9]:3001',
    TIGERBEETLE_CLUSTER_ID: '340282366920938463463374607431768211455',
  }

  it('is Postgres unless TigerBeetle is named, and nothing else', () => {
    expect(parseServerEnv({}).LEDGER_STORE).toBe('postgres')
    expect(parseServerEnv(tigerBeetle).LEDGER_STORE).toBe('tigerbeetle')
    expect(() => parseServerEnv({ LEDGER_STORE: 'mysql' })).toThrow(
      /LEDGER_STORE/
    )
  })

  it('gives the addresses as they are and the cluster id as a number', () => {
    expect(tigerBeetleSettings(parseServerEnv(tigerBeetle))).toEqual({
      addresses: tigerBeetle.TIGERBEETLE_ADDRESSES,
      clusterId: 2n ** 128n - 1n,
    })
  })

  it('takes only addresses the client takes, and never prints them', () => {
    for (const addresses of [
      'tigerbeetle.internal:3001',
      'localhost:3001',
      '10.0.0.7',
      '4001',
      '10.0.0.7:0',
      '10.0.0.7:65536',
      '10.0.0.777:3001',
      'fd00::9:3001',
      '10.0.0.7:3001,',
      '10.0.0.7:3001, 10.0.0.8:3001',
      Array.from({ length: 7 }, () => '10.0.0.7:3001').join(','),
    ]) {
      const attempt = () => parseServerEnv({ TIGERBEETLE_ADDRESSES: addresses })
      expect(thrownMessage(attempt), addresses).toMatch(
        /TIGERBEETLE_ADDRESSES: must be 1 to 6 IP addresses with ports/
      )
      expect(thrownMessage(attempt)).not.toContain(addresses)
    }
  })

  it('takes a cluster id of up to 128 bits', () => {
    for (const id of ['-1', '0x10', '1.5', 'one', `${2n ** 128n}`]) {
      expect(() => parseServerEnv({ TIGERBEETLE_CLUSTER_ID: id })).toThrow(
        /TIGERBEETLE_CLUSTER_ID: must be a whole number of up to 128 bits/
      )
    }
    const zero = { ...tigerBeetle, TIGERBEETLE_CLUSTER_ID: '0' }
    expect(tigerBeetleSettings(parseServerEnv(zero)).clusterId).toBe(0n)
  })

  it('does not start on TigerBeetle without both of its settings, and names what is missing', () => {
    expect(() => validateEnv({ LEDGER_STORE: 'tigerbeetle' })).toThrow(
      'The TigerBeetle ledger store needs TIGERBEETLE_ADDRESSES and TIGERBEETLE_CLUSTER_ID.'
    )
    expect(() =>
      validateEnv({ ...tigerBeetle, TIGERBEETLE_CLUSTER_ID: '' })
    ).toThrow('The TigerBeetle ledger store needs TIGERBEETLE_CLUSTER_ID.')
  })

  it('starts on TigerBeetle with both of its settings, in any environment', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(validateEnv({ ...tigerBeetle, NODE_ENV }).LEDGER_STORE).toBe(
        'tigerbeetle'
      )
    }
    // Its settings alone change nothing
    expect(
      validateEnv({ ...tigerBeetle, LEDGER_STORE: 'postgres' }).LEDGER_STORE
    ).toBe('postgres')
  })
})

describe('validateEnv in demo mode', () => {
  const cronSecret = 'test-only-cron-secret-0001'
  const demoDatabase = 'postgres://app:s3cret@db.internal:5432/demo'

  // Everything the demo needs, and nothing more
  const demo = {
    DEMO_MODE: 'on',
    DATABASE_URL: demoDatabase,
    CRON_SECRET: cronSecret,
    AUTH_SECRET: configured,
  }

  it('starts with mock providers, Better Auth, no sign-up, a database and a cron secret', () => {
    expect(validateEnv(demo)).toMatchObject({
      DEMO_MODE: 'on',
      AUTH_PROVIDER: 'better-auth',
      AUTH_SIGN_UP_ENABLED: false,
    })
    // In production too, with the secret production asks for anyway
    expect(() =>
      validateEnv({
        ...demo,
        NODE_ENV: 'production',
        AUTH_SECRET: configured,
      })
    ).not.toThrow()
    // Each provider named as the mock, as a deployment may spell it out
    expect(() =>
      validateEnv({
        ...demo,
        KYC_PROVIDER: 'mock',
        KYB_PROVIDER: 'mock',
        SCREENING_PROVIDER: 'mock',
        RAILS_PROVIDER: 'mock',
        CUSTODY_PROVIDER: 'mock',
        ISSUER_PROVIDER: 'mock',
        BROKER_PROVIDER: 'mock',
        MARKET_DATA_PROVIDER: 'mock',
        TRAVEL_RULE_PROVIDER: 'mock',
        ALERTS_PROVIDER: 'mock',
      })
    ).not.toThrow()
  })

  it('refuses another identity provider, and says which setting to change', () => {
    for (const provider of ['auth0', 'clerk']) {
      expect(() => validateEnv({ ...demo, AUTH_PROVIDER: provider })).toThrow(
        /^Refusing to start in demo mode: AUTH_PROVIDER is not better-auth\. Set it to better-auth/
      )
    }
  })

  it('refuses sign-up, and says to turn it off', () => {
    expect(() =>
      validateEnv({ ...demo, AUTH_SIGN_UP_ENABLED: 'true' })
    ).toThrow(
      /^Refusing to start in demo mode: AUTH_SIGN_UP_ENABLED is on\. Turn it off/
    )
  })

  it('refuses to start without a database of its own, even where the local one would do', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(() =>
        validateEnv({
          ...demo,
          NODE_ENV,
          AUTH_SECRET: configured,
          DATABASE_URL: undefined,
        })
      ).toThrow(
        /^Refusing to start in demo mode: DATABASE_URL is not set\. Set it to the database of the demo\.$/
      )
    }
  })

  it('refuses a ledger in TigerBeetle, and says why', () => {
    expect(() =>
      validateEnv({
        ...demo,
        LEDGER_STORE: 'tigerbeetle',
        TIGERBEETLE_ADDRESSES: '10.0.0.7:3001',
        TIGERBEETLE_CLUSTER_ID: '7',
      })
    ).toThrow(
      /^Refusing to start in demo mode: LEDGER_STORE is not postgres\. Set it to postgres: TigerBeetle has no sign-in of its own, so it needs a private network/
    )
  })

  it('refuses to start without a cron secret, and says to set one', () => {
    expect(() => validateEnv({ ...demo, CRON_SECRET: undefined })).toThrow(
      /^Refusing to start in demo mode: CRON_SECRET is not set\. Set one/
    )
    // Empty is unset
    expect(() => validateEnv({ ...demo, CRON_SECRET: '' })).toThrow(
      /CRON_SECRET is not set/
    )
  })

  it('refuses to start without an AUTH_SECRET of its own, in every environment', () => {
    // A script run without the deployment's secret would write the demo
    // people's authenticators with the local one, which the deployment
    // cannot read
    for (const NODE_ENV of ['development', 'test', 'production']) {
      for (const AUTH_SECRET of [undefined, '']) {
        expect(() => validateEnv({ ...demo, NODE_ENV, AUTH_SECRET })).toThrow(
          /^Refusing to start in demo mode: AUTH_SECRET is not set\. Set one of its own/
        )
      }
    }
  })

  it('refuses the public development secret, and never prints it', () => {
    const attempt = () =>
      validateEnv({ ...demo, AUTH_SECRET: LOCAL_AUTH_SECRET })
    expect(attempt).toThrow(
      "Refusing to start in demo mode: AUTH_SECRET is the public development value. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one."
    )
    expect(thrownMessage(attempt)).not.toContain(LOCAL_AUTH_SECRET)
  })

  it('names every setting to change at once, and none of their values', () => {
    const attempt = () =>
      validateEnv({
        DEMO_MODE: 'on',
        AUTH_PROVIDER: 'clerk',
        AUTH_SIGN_UP_ENABLED: 'true',
      })
    expect(attempt).toThrow(EnvError)
    expect(attempt).toThrow(
      "Refusing to start in demo mode: AUTH_PROVIDER is not better-auth. Set it to better-auth: the demo signs people in through it. AUTH_SIGN_UP_ENABLED is on. Turn it off: visitors use the demo people. DATABASE_URL is not set. Set it to the database of the demo. CRON_SECRET is not set. Set one: background work and the nightly reset need it. AUTH_SECRET is not set. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one. It encrypts the demo people's authenticators."
    )
    const withValues = () => validateEnv({ ...demo, AUTH_PROVIDER: 'auth0' })
    expect(thrownMessage(withValues)).not.toMatch(
      /s3cret|db\.internal|cron-secret|auth0/
    )
  })

  it('lets each of those settings be with demo mode off', () => {
    for (const DEMO_MODE of [undefined, 'off']) {
      expect(() =>
        validateEnv({
          DEMO_MODE,
          AUTH_PROVIDER: 'auth0',
          AUTH_SIGN_UP_ENABLED: 'true',
        })
      ).not.toThrow()
    }
  })
})

describe('demoModeProblems', () => {
  const demo = parseServerEnv({
    DEMO_MODE: 'on',
    DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/demo',
    CRON_SECRET: 'test-only-cron-secret-0001',
    AUTH_SECRET: configured,
  })

  // Every kind has only its mock today, so the schema itself refuses
  // any other name. A real adapter added to PROVIDER_ADAPTERS later
  // must still be refused in demo mode: these stand in for one. See
  // env.demo-providers.test.ts for the same through validateEnv.
  const withAdapter = (adapters: Record<string, string>) =>
    ({ ...demo, ...adapters }) as unknown as ServerEnv

  it('finds nothing wrong with the settings the demo needs', () => {
    expect(demoModeProblems(demo)).toEqual([])
  })

  it('refuses a provider that is not the mock, and names it', () => {
    expect(demoModeProblems(withAdapter({ RAILS_PROVIDER: 'bank' }))).toEqual([
      'RAILS_PROVIDER is not the mock. Set it to mock.',
    ])
  })

  it('names every provider that is not the mock', () => {
    expect(
      demoModeProblems(
        withAdapter({ KYC_PROVIDER: 'checks', MARKET_DATA_PROVIDER: 'feed' })
      )
    ).toEqual([
      'KYC_PROVIDER, MARKET_DATA_PROVIDER are not the mock. Set each to mock.',
    ])
  })

  it('checks every provider setting', () => {
    for (const name of [
      'KYC_PROVIDER',
      'KYB_PROVIDER',
      'SCREENING_PROVIDER',
      'RAILS_PROVIDER',
      'CUSTODY_PROVIDER',
      'ISSUER_PROVIDER',
      'BROKER_PROVIDER',
      'MARKET_DATA_PROVIDER',
      'TRAVEL_RULE_PROVIDER',
      'ALERTS_PROVIDER',
    ]) {
      expect(demoModeProblems(withAdapter({ [name]: 'real' }))).toEqual([
        `${name} is not the mock. Set it to mock.`,
      ])
    }
  })

  it('asks for an AUTH_SECRET that is not the public development value', () => {
    expect(demoModeProblems({ ...demo, AUTH_SECRET: undefined })).toEqual([
      "AUTH_SECRET is not set. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one. It encrypts the demo people's authenticators.",
    ])
    expect(
      demoModeProblems({ ...demo, AUTH_SECRET: LOCAL_AUTH_SECRET })
    ).toEqual([
      "AUTH_SECRET is the public development value. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one.",
    ])
  })

  it('finds nothing with demo mode off, whatever the rest says', () => {
    expect(
      demoModeProblems(
        withAdapter({
          DEMO_MODE: 'off',
          RAILS_PROVIDER: 'bank',
          AUTH_PROVIDER: 'auth0',
        })
      )
    ).toEqual([])
    expect(demoModeProblems(parseServerEnv({}))).toEqual([])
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

describe('who is told when money stops moving', () => {
  const CHAT = 'https://chat.example.org/hooks/secret-of-the-channel'
  const chat = { ALERTS_PROVIDER: 'webhook', ALERT_WEBHOOK_URL: CHAT }

  it('takes a chat by its address, and a watcher outside', () => {
    const watcher = { HEARTBEAT_URL: 'https://watch.example.org/ping/1' }
    expect(validateEnv({ ...chat, ...watcher })).toMatchObject({
      ...chat,
      ...watcher,
    })
    expect(validateEnv(watcher)).toMatchObject({ ALERTS_PROVIDER: 'mock' })
  })

  it('refuses half a setup, where somebody counts on a message that never comes', () => {
    expect(() => validateEnv({ ALERTS_PROVIDER: 'webhook' })).toThrow(
      /ALERT_WEBHOOK_URL is not set/
    )
    const attempt = () => validateEnv({ ALERT_WEBHOOK_URL: CHAT })
    expect(attempt).toThrow(/no message would leave the app/)
    expect(thrownMessage(attempt)).not.toContain(CHAT)
  })

  it.each(['ALERT_WEBHOOK_URL', 'HEARTBEAT_URL'])(
    'refuses a %s it could not call, and does not repeat it',
    (name) => {
      for (const address of [
        CHAT.replace('https', 'http'),
        CHAT.replace('//', '//user:secret@'),
        `${CHAT}#here`,
        'secret-of-the-channel',
      ]) {
        const attempt = () => parseServerEnv({ [name]: address })
        expect(attempt, address).toThrow(
          new RegExp(`${name}: must be an https:// address`)
        )
        expect(thrownMessage(attempt)).not.toContain('secret')
      }
    }
  )

  it('waits for the schedule between five minutes and a week', () => {
    const late = (value: string) => () =>
      parseServerEnv({ SCHEDULE_LATE_AFTER_MINUTES: value })
        .SCHEDULE_LATE_AFTER_MINUTES
    expect(late('5')()).toBe(5)
    expect(late('10080')()).toBe(10_080)
    expect(late('4')).toThrow(/SCHEDULE_LATE_AFTER_MINUTES/)
    expect(late('10081')).toThrow(/SCHEDULE_LATE_AFTER_MINUTES/)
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

  it('says out loud when nobody would be told that money has stopped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const live = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://app:s3cret-enough@db.example.org/app',
      AUTH_SECRET: configured,
      NEXT_PUBLIC_SITE_URL: 'https://app.example.org',
    }
    validateEnvOrExit(live)
    // No mail leaves such an app either
    expect(warn.mock.calls).toEqual([[NOBODY_TOLD_WARNING], [NO_MAIL_WARNING]])

    warn.mockClear()
    const chat = {
      ALERTS_PROVIDER: 'webhook',
      ALERT_WEBHOOK_URL: 'https://chat.example.org/hooks/1',
    }
    validateEnvOrExit({ ...live, ...chat })
    expect(warn.mock.calls).toEqual([[NO_MAIL_WARNING]])
    warn.mockClear()
    // Nor where there is no money: a build without a database, the demo
    validateEnvOrExit({ ...live, DATABASE_URL: '' })
    validateEnvOrExit({
      ...live,
      DEMO_MODE: 'on',
      CRON_SECRET: 'a-secret-of-the-schedule',
    })
    expect(warn).not.toHaveBeenCalled()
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
