import 'server-only'

import { z } from 'zod'

import {
  describeIssues,
  EnvError,
  findPlaceholders,
  parsePublicEnv,
  publicEnvSchema,
  withoutEmpty,
  type PublicEnv,
} from '~lib/env'
import { AUTH_PROVIDERS } from '~server/auth/provider'
import {
  MOCK_ADAPTER,
  PROVIDER_ADAPTERS,
  type ProviderKind,
} from '~server/providers/kinds'

/** The database docker-compose.yml starts, for local development. */
export const LOCAL_DATABASE_URL = 'postgres://acme:acme@localhost:5432/acme'

/**
 * Signs session cookies in development and tests, so the app runs
 * without setup. It is public, and production refuses to start with it.
 */
export const LOCAL_AUTH_SECRET = 'local-development-only-not-a-secret'

const flag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true')

/**
 * Which adapter a kind of provider uses. Only a name listed for the
 * kind in PROVIDER_ADAPTERS passes, so a typo stops the boot and never
 * reaches a request. Every kind defaults to its mock.
 */
const providerAdapter = <Kind extends ProviderKind>(kind: Kind) => {
  const names = PROVIDER_ADAPTERS[kind]
  return z
    .enum(names, { error: `must be one of: ${names.join(', ')}` })
    .default(MOCK_ADAPTER)
}

/** Server settings. Read them through serverEnv(), never process.env. */
export const serverEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  /** Vercel Web Analytics on the marketing pages. */
  ANALYTICS_ENABLED: flag('false'),
  /**
   * Postgres connection string. Read it through databaseUrl(), which
   * falls back to the local database outside production.
   */
  DATABASE_URL: z
    .url({
      protocol: /^postgres(ql)?$/,
      error: 'must be a postgres:// connection string',
    })
    .optional(),
  /**
   * Most connections one instance of the app opens. Keep it small on
   * serverless, where every instance has its own pool. At least 2
   * where there is a database (see validateEnv). The mock providers
   * keep their state through a pool of their own, of
   * MOCK_PROVIDER_POOL_MAX more connections, opened only when a mock is
   * called.
   */
  DATABASE_POOL_MAX: z.coerce
    .number({ error: 'must be a whole number from 1 to 50' })
    .int({ error: 'must be a whole number from 1 to 50' })
    .min(1, { error: 'must be a whole number from 1 to 50' })
    .max(50, { error: 'must be a whole number from 1 to 50' })
    .default(5),
  /** The identity provider behind the AuthAdapter. */
  AUTH_PROVIDER: z.enum(AUTH_PROVIDERS).default('better-auth'),
  /**
   * Signs session cookies and encrypts authenticator secrets. Read it
   * through authSecret(), which falls back to a public value outside
   * production.
   */
  AUTH_SECRET: z
    .string()
    .min(32, { error: 'must be at least 32 characters' })
    .optional(),
  /** Lets visitors create an account. Off unless turned on. */
  AUTH_SIGN_UP_ENABLED: flag('false'),
  /**
   * The kill switch for step-up checks. `off` lets protected requests
   * through without a grant and writes a critical audit row for each.
   */
  STEP_UP_ENFORCEMENT: z.enum(['on', 'off']).default('on'),
  /**
   * What a scheduler sends as a bearer token to call the routes under
   * /api/cron. Without it those routes answer 503 and run nothing.
   * It travels in a header, so no spaces or line breaks.
   */
  CRON_SECRET: z
    .string()
    .regex(/^[\x21-\x7e]{16,}$/, {
      error: 'must be at least 16 characters, with no spaces',
    })
    .optional(),
  /** The adapter behind each provider port. See docs/providers. */
  KYC_PROVIDER: providerAdapter('kyc'),
  SCREENING_PROVIDER: providerAdapter('screening'),
  RAILS_PROVIDER: providerAdapter('rails'),
  CUSTODY_PROVIDER: providerAdapter('custody'),
  ISSUER_PROVIDER: providerAdapter('issuer'),
  BROKER_PROVIDER: providerAdapter('broker'),
  MARKET_DATA_PROVIDER: providerAdapter('marketData'),
  /**
   * How long a mock provider takes to settle what it accepted, in
   * seconds. Zero settles at once, which the tests use.
   */
  MOCK_SETTLE_SECONDS: z.coerce
    .number({ error: 'must be a whole number from 0 to 3600' })
    .int({ error: 'must be a whole number from 0 to 3600' })
    .min(0, { error: 'must be a whole number from 0 to 3600' })
    .max(3600, { error: 'must be a whole number from 0 to 3600' })
    .default(20),
  /**
   * How long a newly added withdrawal address waits before money can
   * be sent to it, in hours. Zero allows it at once.
   */
  DESTINATION_COOL_OFF_HOURS: z.coerce
    .number({ error: 'must be a whole number of hours from 0 to 720' })
    .int({ error: 'must be a whole number of hours from 0 to 720' })
    .min(0, { error: 'must be a whole number of hours from 0 to 720' })
    .max(720, { error: 'must be a whole number of hours from 0 to 720' })
    .default(24),
  /**
   * How long after a bank transfer settled the app keeps asking the
   * bank whether it was sent back, in hours. Zero stops at once.
   * Unset, it is 1440 (60 days), which fits a real bank, and 1 with
   * the mock bank, whose late returns come within a minute
   * (bankReturnWindowHours in src/server/transfers/return-window.ts).
   * Only digits are taken: a space, `0x18` or `1e1` would read as a
   * number and change the watch without anyone meaning to.
   */
  BANK_RETURN_WINDOW_HOURS: z
    .string()
    .regex(/^\d{1,4}$/, {
      error: 'must be a whole number of hours from 0 to 4320',
    })
    .transform(Number)
    .pipe(
      z
        .number()
        .max(4320, { error: 'must be a whole number of hours from 0 to 4320' })
    )
    .optional(),
  /** The commit this build was made from. Vercel sets it. */
  VERCEL_GIT_COMMIT_SHA: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/, { error: 'must be a git commit hash' })
    .optional(),
})

export type ServerEnv = z.infer<typeof serverEnvSchema>

const checkedNames = [
  ...Object.keys(serverEnvSchema.shape),
  ...Object.keys(publicEnvSchema.shape),
]

export function parseServerEnv(
  source: Record<string, string | undefined>
): ServerEnv {
  const result = serverEnvSchema.safeParse(withoutEmpty(source))
  if (!result.success) {
    throw new EnvError(
      `Invalid server environment: ${describeIssues(result.error)}`
    )
  }
  return result.data
}

/**
 * Checks every setting the app reads. In production it also refuses
 * values that still look like placeholders, so a half-configured deploy
 * fails at boot instead of at the first request. Errors name the
 * variables and never print their values.
 */
export function validateEnv(
  source: Record<string, string | undefined> = process.env
): ServerEnv & PublicEnv {
  const server = parseServerEnv(source)
  const pub = parsePublicEnv(source)

  // A route writes some audit rows outside the transaction it holds
  // open: auditNow in src/server/http/define-route.ts records a refusal,
  // such as a missing step-up, so that the row survives the rollback.
  // That write needs a second connection while the first is held. With
  // a pool of one it waits for a connection that never comes free, and
  // the request fails after the connect timeout with nothing recorded.
  if (isDatabaseConfigured(server) && server.DATABASE_POOL_MAX < 2) {
    throw new EnvError(
      'DATABASE_POOL_MAX is 1, and the app needs at least 2: a route records a refusal through a second connection while its transaction holds the first. Raise it.'
    )
  }

  if (server.NODE_ENV === 'production') {
    const placeholders = findPlaceholders(source, checkedNames)
    if (placeholders.length > 0) {
      throw new EnvError(
        `Refusing to start in production: ${placeholders.join(', ')} still ${
          placeholders.length === 1 ? 'looks' : 'look'
        } like a placeholder. Set real values.`
      )
    }
    if (server.AUTH_SECRET === LOCAL_AUTH_SECRET) {
      throw new EnvError(
        'Refusing to start in production: AUTH_SECRET is the public development value. Generate a new one.'
      )
    }
    // A database without a secret is half a setup: sign-in would fail
    // on the first request. No database at all is fine, and the pages
    // that need one say so.
    if (
      server.DATABASE_URL &&
      server.AUTH_PROVIDER === 'better-auth' &&
      !server.AUTH_SECRET
    ) {
      throw new EnvError(
        'Refusing to start in production: DATABASE_URL is set but AUTH_SECRET is not. Sign-in needs both.'
      )
    }
  }

  return { ...server, ...pub }
}

let cached: ServerEnv | undefined

/** The parsed server settings, read once. */
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env)
  return cached
}

/**
 * The database to connect to. Development and tests fall back to the
 * local database, so the app runs after `docker compose up`. Production
 * never guesses: a missing value is an error.
 */
export function databaseUrl(env: ServerEnv = serverEnv()): string {
  if (env.DATABASE_URL) return env.DATABASE_URL
  if (env.NODE_ENV === 'production') {
    throw new EnvError('DATABASE_URL is not set')
  }
  return LOCAL_DATABASE_URL
}

/**
 * Whether there is a database to talk to. Outside production there
 * always is one to try, the local database. In production it has to be
 * configured, and until it is, the pages and routes that need it answer
 * "not configured" instead of failing.
 */
export function isDatabaseConfigured(env: ServerEnv = serverEnv()): boolean {
  return env.NODE_ENV !== 'production' || Boolean(env.DATABASE_URL)
}

/**
 * The secret for session cookies and authenticator secrets. Like the
 * database, development and tests get a default and production never
 * guesses.
 */
export function authSecret(env: ServerEnv = serverEnv()): string {
  if (env.AUTH_SECRET) return env.AUTH_SECRET
  if (env.NODE_ENV === 'production') {
    throw new EnvError('AUTH_SECRET is not set')
  }
  return LOCAL_AUTH_SECRET
}

/** What the server prints at boot while the step-up kill switch is on. */
export const STEP_UP_OFF_WARNING =
  'STEP_UP_ENFORCEMENT is off. Protected requests pass without a fresh second factor, and each one is written to the audit log as critical. Turn it back on as soon as the second factor works again.'

/**
 * validateEnv() for server boot: on a bad setting it prints the reason
 * and stops the process, so the server never starts half configured.
 * A setting that is valid and dangerous is said out loud.
 */
export function validateEnvOrExit(
  source: Record<string, string | undefined> = process.env
) {
  try {
    const env = validateEnv(source)
    if (env.STEP_UP_ENFORCEMENT === 'off') console.warn(STEP_UP_OFF_WARNING)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
