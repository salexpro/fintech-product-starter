import { randomBytes } from 'node:crypto'

/**
 * The settings of an end-to-end run, in one place. The config, the
 * global setup and the tests all read them from here.
 *
 * The defaults run against the Postgres that docker-compose.yml starts.
 * The tests use a database of their own on it, `acme_e2e`, and never
 * touch the database that `pnpm dev` uses. The run in demo mode
 * (playwright.demo.config.ts) has its own, `acme_demo_e2e`.
 */

/**
 * What a scheduler sends to the cron routes. This one and the session
 * secret below are made-up values for the local test server. Neither
 * is a secret, and neither is used anywhere else.
 */
export const cronSecret = 'e2e-only-cron-e2e-only-cron'
const authSecret = 'e2e-only-e2e-only-e2e-only-e2e-only'

/**
 * How long the mock providers take to settle, in seconds. Long enough
 * that a test sees each pending state, short enough to keep the run
 * fast.
 */
export const mockSettleSeconds = 3

/** The tag of the smoke tests, the only ones that run against a deployment. */
export const SMOKE_TAG = '@smoke'

/**
 * Where the app keeps its ledger. With E2E_LEDGER_STORE=tigerbeetle it is the
 * TigerBeetle that docker-compose.yml starts, or the one that
 * E2E_TIGERBEETLE_ADDRESSES names.
 */
function ledgerEnvFrom(
  env: Record<string, string | undefined>
): Record<string, string> {
  return env.E2E_LEDGER_STORE === 'tigerbeetle'
    ? {
        LEDGER_STORE: 'tigerbeetle',
        TIGERBEETLE_ADDRESSES:
          env.E2E_TIGERBEETLE_ADDRESSES ?? '127.0.0.1:3001',
        TIGERBEETLE_CLUSTER_ID: '0',
      }
    : {}
}

/** The settings of a run, from the variables it was started with. */
export function settingsFrom(env: Record<string, string | undefined>) {
  /**
   * Set it to run the smoke tests against a deployment, such as the
   * public demo. Nothing is built, started or seeded then.
   */
  const remoteBaseUrl = env.E2E_BASE_URL?.replace(/\/$/, '') || undefined
  /** The port of the production build the tests start. */
  const port = Number(env.E2E_PORT ?? 3100)
  const baseURL = remoteBaseUrl ?? `http://localhost:${port}`
  /**
   * The database the app under test uses. The global setup builds a
   * template next to it, and each spec file starts from a fresh copy
   * of that template. Each ledger store has its own, because the app
   * does not start on a database whose ledger is in the other.
   */
  const databaseUrl =
    env.E2E_DATABASE_URL ??
    `postgres://acme:acme@localhost:5432/${env.E2E_LEDGER_STORE === 'tigerbeetle' ? 'acme_tigerbeetle_e2e' : 'acme_e2e'}`

  return {
    remoteBaseUrl,
    port,
    baseURL,
    databaseUrl,
    /**
     * Against a deployment, only the smoke tests: every other test
     * signs in and moves money, and resets a database of its own.
     */
    grep: remoteBaseUrl ? new RegExp(SMOKE_TAG) : undefined,
    appEnv: { ...appEnvFor(baseURL, databaseUrl), ...ledgerEnvFrom(env) },
  }
}

/**
 * Every setting the app under test, its migration and its seed read.
 * Each one is set here, defaults included, so a value in the shell or
 * in a .env file cannot change what the tests run against. An empty
 * value counts as unset (src/server/env.ts), and still keeps a .env
 * file from setting it. A test (settings.test.ts) fails when the app
 * reads a setting this list leaves out.
 *
 * The app runs as a product would, on the mock providers and with
 * sign-up off, and with demo mode off: the demo's caps and write
 * budgets are its own, and the journeys test the product. Every amount
 * they move stays under those caps all the same. Analytics are on, so
 * the tests can show that they load on the marketing pages and nowhere
 * else.
 */
function appEnvFor(
  baseURL: string,
  databaseUrl: string
): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: '5',
    LEDGER_STORE: 'postgres',
    TIGERBEETLE_ADDRESSES: '',
    TIGERBEETLE_CLUSTER_ID: '',
    AUTH_SECRET: authSecret,
    CRON_SECRET: cronSecret,
    NEXT_PUBLIC_SITE_URL: baseURL,
    DEMO_MODE: 'off',
    ANALYTICS_ENABLED: 'true',
    AUTH_PROVIDER: 'better-auth',
    AUTH_SIGN_UP_ENABLED: 'false',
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
    ALERT_WEBHOOK_URL: '',
    HEARTBEAT_URL: '',
    EMAIL_PROVIDER: 'mock',
    // No schedule calls the app under test
    SCHEDULE_LATE_AFTER_MINUTES: '10080',
    MOCK_SETTLE_SECONDS: String(mockSettleSeconds),
    DESTINATION_COOL_OFF_HOURS: '24',
    // One hour with the mock bank
    BANK_RETURN_WINDOW_HOURS: '',
    DEPOSIT_HOLD_DAYS: '5',
    RECOVERY_HOLD_HOURS: '24',
    BENEFICIAL_OWNER_THRESHOLD_BPS: '2500',
    KYB_RETENTION_DAYS: '1827',
    TRAVEL_RULE_EXCHANGE_FROM: '0',
    TRAVEL_RULE_CONTROL_FROM: '1000',
    TRAVEL_RULE_ANSWER_HOURS: '24',
    TRAVEL_RULE_RETENTION_DAYS: '1827',
    // Above what the other journeys release, resolve and settle
    SECOND_APPROVAL_FROM: '400',
    VERCEL_GIT_COMMIT_SHA: '',
    NEXT_TELEMETRY_DISABLED: '1',
  }
}

export const { remoteBaseUrl, port, baseURL, databaseUrl, grep, appEnv } =
  settingsFrom(process.env)

/** Whether the app under test keeps its ledger in TigerBeetle. */
export const onTigerBeetle = appEnv.LEDGER_STORE === 'tigerbeetle'

/**
 * The settings of the run in demo mode (playwright.demo.config.ts): the
 * app as the public demo runs it, on a port and a database of its own.
 * Its database starts empty and migrated, and the world is built by
 * one call to the reset route, as a new deployment builds it.
 */
export function demoSettingsFrom(env: Record<string, string | undefined>) {
  const port = Number(env.E2E_DEMO_PORT ?? 3101)
  const baseURL = `http://localhost:${port}`
  const databaseUrl =
    env.E2E_DEMO_DATABASE_URL ??
    'postgres://acme:acme@localhost:5432/acme_demo_e2e'
  const demoEnv: Record<string, string> = {
    ...appEnvFor(baseURL, databaseUrl),
    DEMO_MODE: 'on',
    // Demo mode refuses the public development secret. This one is
    // made for the run and kept nowhere, and the tests never need it.
    AUTH_SECRET:
      env.E2E_DEMO_AUTH_SECRET || randomBytes(32).toString('base64url'),
    // The demo's pages are checked here, not its analytics
    ANALYTICS_ENABLED: 'false',
  }
  return { port, baseURL, databaseUrl, appEnv: demoEnv }
}

// One throwaway secret per run: made by the first process that reads
// this file, and inherited by every process it starts (the build, the
// server, the workers), so they all agree on it
process.env.E2E_DEMO_AUTH_SECRET ||= randomBytes(32).toString('base64url')

export const demo = demoSettingsFrom(process.env)
