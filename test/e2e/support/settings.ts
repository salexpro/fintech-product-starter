/**
 * The settings of an end-to-end run, in one place. The config, the
 * global setup and the tests all read them from here.
 *
 * The defaults run against the Postgres that docker-compose.yml starts.
 * The tests use a database of their own on it, `acme_e2e`, and never
 * touch the database that `pnpm dev` uses.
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
   * of that template.
   */
  const databaseUrl =
    env.E2E_DATABASE_URL ?? 'postgres://acme:acme@localhost:5432/acme_e2e'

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
    appEnv: appEnvFor(baseURL, databaseUrl),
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
    AUTH_SECRET: authSecret,
    CRON_SECRET: cronSecret,
    NEXT_PUBLIC_SITE_URL: baseURL,
    DEMO_MODE: 'off',
    ANALYTICS_ENABLED: 'true',
    AUTH_PROVIDER: 'better-auth',
    AUTH_SIGN_UP_ENABLED: 'false',
    STEP_UP_ENFORCEMENT: 'on',
    KYC_PROVIDER: 'mock',
    SCREENING_PROVIDER: 'mock',
    RAILS_PROVIDER: 'mock',
    CUSTODY_PROVIDER: 'mock',
    ISSUER_PROVIDER: 'mock',
    BROKER_PROVIDER: 'mock',
    MARKET_DATA_PROVIDER: 'mock',
    MOCK_SETTLE_SECONDS: String(mockSettleSeconds),
    DESTINATION_COOL_OFF_HOURS: '24',
    // One hour with the mock bank
    BANK_RETURN_WINDOW_HOURS: '',
    VERCEL_GIT_COMMIT_SHA: '',
    NEXT_TELEMETRY_DISABLED: '1',
  }
}

export const { remoteBaseUrl, port, baseURL, databaseUrl, grep, appEnv } =
  settingsFrom(process.env)
