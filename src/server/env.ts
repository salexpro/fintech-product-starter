import 'server-only'

import { z } from 'zod'

import {
  describeIssues,
  EnvError,
  findPlaceholders,
  parsePublicEnv,
  publicEnvSchema,
  wholeNumber,
  withoutEmpty,
  type PublicEnv,
} from '~lib/env'
import { SECOND_APPROVAL_FROM_PATTERN } from '~domain/approvals/policy'
import { MAX_OWNER_THRESHOLD_BPS } from '~domain/business/parties'
import { checkWebhookUrl } from '~domain/integrations/webhook-url'
import { SCHEDULE_LATE_AFTER_MINUTES } from '~domain/alerts/timings'
import { LEDGER_STORES } from '~domain/ledger/stores'
import { AUTH_PROVIDERS } from '~server/auth/provider'
import {
  MOCK_ADAPTER,
  PROVIDER_ADAPTERS,
  PROVIDER_ENV,
  PROVIDER_KINDS,
  type ProviderEnvName,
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

/**
 * An address the app calls, with a secret in it. It is checked at boot the
 * way it is before a call (sendWebhook), and the error never repeats it.
 */
const secretAddress = () =>
  z
    .string()
    .refine((value) => checkWebhookUrl(value).ok, {
      error:
        'must be an https:// address, with no user name, password or # in it',
    })
    .optional()

/**
 * An IP address and a port. TigerBeetle's client takes no host names, and
 * IPv6 only in brackets.
 */
function isReplicaAddress(value: string): boolean {
  const [, v6, v4, port] = /^(?:\[(.+)\]|([\d.]+)):(\d{1,5})$/.exec(value) ?? []
  const ip = v6 ? z.ipv6().safeParse(v6) : z.ipv4().safeParse(v4)
  return ip.success && Number(port) > 0 && Number(port) <= 65_535
}

/** The most replicas a TigerBeetle cluster can have. */
const MAX_REPLICAS = 6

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
   * where there is a database (see validateEnv). Two small pools come on
   * top, each opened on first use: IMMEDIATE_POOL_MAX connections for
   * what commits while a transaction is open, and MOCK_PROVIDER_POOL_MAX
   * for the mock providers.
   */
  DATABASE_POOL_MAX: wholeNumber({ min: 1, max: 50, fallback: 5 }),
  /**
   * The database that holds the ledger, for the whole app and for good
   * (docs/adr/0013-ledger-store.md). TigerBeetle needs the two settings
   * below as well.
   */
  LEDGER_STORE: z.enum(LEDGER_STORES).default('postgres'),
  /**
   * Every replica of the TigerBeetle cluster, in the order of the
   * cluster, split by commas and with no spaces.
   */
  TIGERBEETLE_ADDRESSES: z
    .string()
    .refine(
      (value) => {
        const addresses = value.split(',')
        return (
          addresses.length <= MAX_REPLICAS && addresses.every(isReplicaAddress)
        )
      },
      {
        error: `must be 1 to ${MAX_REPLICAS} IP addresses with ports, split by commas, such as 127.0.0.1:3001. TigerBeetle takes no host names`,
      }
    )
    .optional(),
  /**
   * The cluster's id, a whole number of up to 128 bits. With the wrong one
   * TigerBeetle does not answer at all, so it has no default.
   */
  TIGERBEETLE_CLUSTER_ID: z
    .string()
    .refine((value) => /^\d{1,39}$/.test(value) && BigInt(value) < 2n ** 128n, {
      error: 'must be a whole number of up to 128 bits',
    })
    .optional(),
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
  KYB_PROVIDER: providerAdapter('kyb'),
  SCREENING_PROVIDER: providerAdapter('screening'),
  RAILS_PROVIDER: providerAdapter('rails'),
  CUSTODY_PROVIDER: providerAdapter('custody'),
  ISSUER_PROVIDER: providerAdapter('issuer'),
  BROKER_PROVIDER: providerAdapter('broker'),
  MARKET_DATA_PROVIDER: providerAdapter('marketData'),
  STATEMENTS_PROVIDER: providerAdapter('statements'),
  TRAVEL_RULE_PROVIDER: providerAdapter('travelRule'),
  ALERTS_PROVIDER: providerAdapter('alerts'),
  EMAIL_PROVIDER: providerAdapter('email'),
  /**
   * Where `ALERTS_PROVIDER=webhook` sends a message: the incoming webhook
   * of a chat. Whoever has the address can write there, so it is a secret.
   */
  ALERT_WEBHOOK_URL: secretAddress(),
  /**
   * An address outside that is called at the end of every scheduled run,
   * unless the app could not tell anybody what is wrong. A service that
   * expects the calls tells somebody when they stop (docs/alerts.md). It is
   * a secret too.
   */
  HEARTBEAT_URL: secretAddress(),
  /**
   * After how many minutes without a scheduled run somebody is told. Three
   * times what the schedule promises is a good value.
   */
  SCHEDULE_LATE_AFTER_MINUTES: wholeNumber({
    min: 5,
    max: 10_080,
    fallback: SCHEDULE_LATE_AFTER_MINUTES,
    unit: 'minutes',
  }),
  /**
   * How long a mock provider takes to settle what it accepted, in
   * seconds. Zero settles at once, which the tests use.
   */
  MOCK_SETTLE_SECONDS: wholeNumber({ min: 0, max: 3600, fallback: 20 }),
  /**
   * How long a newly added withdrawal address waits before money can
   * be sent to it, in hours. Zero allows it at once.
   */
  DESTINATION_COOL_OFF_HOURS: wholeNumber({
    min: 0,
    max: 720,
    fallback: 24,
    unit: 'hours',
  }),
  /**
   * How long after a bank transfer settled the app keeps asking the
   * bank whether it was sent back, in hours. Zero stops at once.
   * Unset, it is 1440 (60 days), which fits a real bank, and 1 with
   * the mock bank, whose late returns come within a minute
   * (bankReturnWindowHours in src/server/transfers/return-window.ts).
   * A value of only spaces takes the long default, 1440: a watch that
   * runs too long costs a few checks, one that ends too soon misses a
   * return.
   */
  BANK_RETURN_WINDOW_HOURS: wholeNumber({
    min: 0,
    max: 4320,
    fallback: 1440,
    unit: 'hours',
  }).optional(),
  /**
   * How many days a deposit cannot leave after it arrived, since the bank
   * can still take it back. It can be traded and converted. Zero lets it
   * leave at once. Read it through getRouteRuntime().depositHoldDays
   * (docs/limits.md).
   */
  DEPOSIT_HOLD_DAYS: wholeNumber({
    min: 0,
    max: 90,
    fallback: 5,
    unit: 'days',
  }),
  /**
   * How long nothing leaves an account after somebody got back into it, in
   * hours. It can be shorter than a day and cannot be turned off. Read it
   * through getRouteRuntime().recoveryHoldHours (docs/auth/recovery.md).
   */
  RECOVERY_HOLD_HOURS: wholeNumber({
    min: 1,
    max: 720,
    fallback: 24,
    unit: 'hours',
  }),
  /**
   * The share at which a person counts as an owner of a business, in
   * hundredths of a percent. 2500 is 25%, which is also the most it
   * takes. An application keeps the one it was sent under.
   */
  BENEFICIAL_OWNER_THRESHOLD_BPS: wholeNumber({
    min: 1,
    max: MAX_OWNER_THRESHOLD_BPS,
    fallback: MAX_OWNER_THRESHOLD_BPS,
  }),
  /**
   * How long the details of a business that was never verified are kept
   * after its application ended, in days. Five years unless set
   * (src/server/business/purge.ts).
   */
  KYB_RETENTION_DAYS: wholeNumber({
    min: 1,
    max: 3650,
    fallback: 1827,
    unit: 'days',
  }),
  /**
   * Travel Rule amounts, in whole ACUSD and with no conversion to euros
   * or dollars. A send to a provider at or above EXCHANGE_FROM waits
   * until that provider has the details. A send to a self-hosted wallet
   * at or above CONTROL_FROM waits until its holder is settled. Each
   * send keeps the values it was made under. They are settings, and no
   * value of them makes the app compliant (docs/flows/travel-rule.md).
   */
  TRAVEL_RULE_EXCHANGE_FROM: wholeNumber({
    min: 0,
    max: 1_000_000,
    fallback: 0,
  }),
  TRAVEL_RULE_CONTROL_FROM: wholeNumber({
    min: 0,
    max: 1_000_000,
    fallback: 1000,
  }),
  /** Hours a provider has to answer before a person looks. */
  TRAVEL_RULE_ANSWER_HOURS: wholeNumber({
    min: 1,
    max: 720,
    fallback: 24,
    unit: 'hours',
  }),
  /**
   * Days the names in a Travel Rule record are kept after its send
   * ended, and the name on an address after it was removed. Five years
   * unless set (src/server/travel-rule/purge.ts).
   */
  TRAVEL_RULE_RETENTION_DAYS: wholeNumber({
    min: 1,
    max: 3650,
    fallback: 1827,
    unit: 'days',
  }),
  /**
   * From how many dollars an ops action that releases money needs a
   * second person, such as 1000 or 250.50. `0` is every amount, and
   * unset is off. One ACUSD counts as one dollar. While it is set,
   * giving someone a staff role that can act needs a second person too.
   * Demo mode uses an amount of its own. Read it through
   * getRouteRuntime().secondApprovalFrom (docs/flows/second-approval.md).
   */
  SECOND_APPROVAL_FROM: z
    .string()
    .regex(SECOND_APPROVAL_FROM_PATTERN, {
      error: 'must be an amount in dollars, such as 1000 or 250.50',
    })
    .optional(),
  /**
   * The public demo. `on` puts a banner on every page and turns on the
   * demo's own routes and scripts. Off unless turned on. Read it
   * through demoMode() in src/server/demo/mode.ts. validateEnv refuses
   * to start in demo mode without the settings it needs (see
   * demoModeProblems). It is read when pages are prerendered, so set
   * it for the build too. See docs/demo.md.
   */
  DEMO_MODE: z.enum(['on', 'off']).default('off'),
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
 * fails at boot instead of at the first request. In demo mode it
 * refuses what the demo cannot run on (demoModeProblems). Errors name
 * the variables and never print their values.
 */
export function validateEnv(
  source: Record<string, string | undefined> = process.env
): ServerEnv & PublicEnv {
  const server = parseServerEnv(source)
  const pub = parsePublicEnv(source)

  // A write holds its connection from the start of its transaction to
  // the end. With a pool of one, every other request on the instance
  // waits for it, and fails after the connect timeout when it is slow.
  if (isDatabaseConfigured(server) && server.DATABASE_POOL_MAX < 2) {
    throw new EnvError(
      'DATABASE_POOL_MAX is 1, and the app needs at least 2: with one, every request waits for whichever holds a transaction open. Raise it.'
    )
  }

  const demoProblems = demoModeProblems(server)
  if (demoProblems.length > 0) {
    throw new EnvError(
      `Refusing to start in demo mode: ${demoProblems.join(' ')}`
    )
  }

  // An alert that goes nowhere is worse than none: somebody counts on it
  if (server.ALERTS_PROVIDER === 'webhook' && !server.ALERT_WEBHOOK_URL) {
    throw new EnvError(
      'ALERTS_PROVIDER is webhook, but ALERT_WEBHOOK_URL is not set. Set the address the messages go to.'
    )
  }
  if (server.ALERTS_PROVIDER !== 'webhook' && server.ALERT_WEBHOOK_URL) {
    throw new EnvError(
      'ALERT_WEBHOOK_URL is set, but ALERTS_PROVIDER is not webhook, so no message would leave the app. Set it to webhook, or remove the address.'
    )
  }

  // Refuses a store that has no address
  if (server.LEDGER_STORE === 'tigerbeetle') tigerBeetleSettings(server)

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

/**
 * Why the demo cannot start on these settings: one sentence for each
 * setting to change. Empty when it can, and always empty with demo
 * mode off.
 *
 * The demo is open to anyone, so it runs on simulated providers and
 * the demo people only: no real adapter, no other identity provider
 * and no sign-up. It needs a database of its own, never the local
 * fallback, with the ledger in it, and CRON_SECRET for the background
 * work and the nightly reset.
 */
export function demoModeProblems(env: ServerEnv): string[] {
  if (env.DEMO_MODE !== 'on') return []
  const problems: string[] = []

  // Read as a plain string: today every kind has only its mock, and a
  // real adapter added later must be refused here all the same
  const adapterOf = (name: ProviderEnvName): string => env[name]
  const real = PROVIDER_KINDS.map((kind) => PROVIDER_ENV[kind]).filter(
    (name) => adapterOf(name) !== MOCK_ADAPTER
  )
  if (real.length > 0) {
    problems.push(
      real.length === 1
        ? `${real[0]} is not the mock. Set it to mock.`
        : `${real.join(', ')} are not the mock. Set each to mock.`
    )
  }
  if (env.AUTH_PROVIDER !== 'better-auth') {
    problems.push(
      'AUTH_PROVIDER is not better-auth. Set it to better-auth: the demo signs people in through it.'
    )
  }
  if (env.AUTH_SIGN_UP_ENABLED) {
    problems.push(
      'AUTH_SIGN_UP_ENABLED is on. Turn it off: visitors use the demo people.'
    )
  }
  if (!env.DATABASE_URL) {
    problems.push(
      'DATABASE_URL is not set. Set it to the database of the demo.'
    )
  }
  if (env.LEDGER_STORE !== 'postgres') {
    problems.push(
      'LEDGER_STORE is not postgres. Set it to postgres: TigerBeetle has no sign-in of its own, so it needs a private network, and it takes few clients, where the demo runs as many short-lived functions.'
    )
  }
  if (!env.CRON_SECRET) {
    problems.push(
      'CRON_SECRET is not set. Set one: background work and the nightly reset need it.'
    )
  }
  // The demo people's authenticator secrets are encrypted with it. A
  // script that ran with the local fallback would write them in a form
  // the deployment cannot read, in any NODE_ENV
  if (!env.AUTH_SECRET) {
    problems.push(
      "AUTH_SECRET is not set. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one. It encrypts the demo people's authenticators."
    )
  } else if (env.AUTH_SECRET === LOCAL_AUTH_SECRET) {
    problems.push(
      "AUTH_SECRET is the public development value. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one."
    )
  }
  return problems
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

/** How to reach TigerBeetle. Both settings are needed, and nothing is guessed. */
export function tigerBeetleSettings(env: ServerEnv = serverEnv()): {
  addresses: string
  clusterId: bigint
} {
  const missing = (
    ['TIGERBEETLE_ADDRESSES', 'TIGERBEETLE_CLUSTER_ID'] as const
  ).filter((name) => env[name] === undefined)
  if (missing.length > 0) {
    throw new EnvError(
      `The TigerBeetle ledger store needs ${missing.join(' and ')}.`
    )
  }
  return {
    addresses: env.TIGERBEETLE_ADDRESSES!,
    clusterId: BigInt(env.TIGERBEETLE_CLUSTER_ID!),
  }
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

/** What the server prints at boot when an alert would reach nobody. */
export const NOBODY_TOLD_WARNING =
  'ALERTS_PROVIDER is mock. When money stops moving, the ops console says so and nobody is told. Set it to webhook, with ALERT_WEBHOOK_URL.'

/** What the server prints at boot when no mail would leave the app. */
export const NO_MAIL_WARNING =
  'EMAIL_PROVIDER is mock. Nobody gets a mail, so nobody who forgot their password gets back in, and nobody is told when somebody else did. Write an adapter for your provider (docs/providers/email.md).'

/** Whether real people use this deployment, with a mock where they notice. */
const isMockForPeople = (env: ServerEnv, selected: string) =>
  env.NODE_ENV === 'production' &&
  Boolean(env.DATABASE_URL) &&
  env.DEMO_MODE === 'off' &&
  selected === MOCK_ADAPTER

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
    if (isMockForPeople(env, env.ALERTS_PROVIDER)) {
      console.warn(NOBODY_TOLD_WARNING)
    }
    if (isMockForPeople(env, env.EMAIL_PROVIDER)) console.warn(NO_MAIL_WARNING)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
