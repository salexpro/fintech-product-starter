import {
  defineConfig,
  devices,
  type ReporterDescription,
} from '@playwright/test'

import {
  appEnv,
  baseURL,
  grep,
  onTigerBeetle,
  port,
  remoteBaseUrl,
} from './test/e2e/support/settings'

/**
 * End-to-end tests: a browser walks through the app as people do.
 *
 *   pnpm test:e2e     every journey, against a production build
 *   pnpm test:smoke   the smoke tests, which change nothing
 *
 * The app under test is `next build` and `next start`, with a database
 * of its own (test/e2e/support/database.ts), the mock providers and
 * demo mode off (test/e2e/support/settings.ts). With E2E_BASE_URL set,
 * nothing is built or started, and only the smoke tests run, against
 * that address: the others sign in, move money and reset a database.
 *
 * One worker: every spec file starts by putting the one database back
 * as it was seeded, so two files cannot run at once. CI splits the
 * files into shards instead, each with its own database and server.
 *
 * With E2E_LEDGER_STORE=tigerbeetle the app keeps its ledger in TigerBeetle
 * (test/e2e/support/settings.ts).
 */
const ci = Boolean(process.env.CI)

export default defineConfig({
  testDir: './test/e2e',
  testMatch: '**/*.spec.ts',
  // Demo mode has a run of its own (playwright.demo.config.ts)
  testIgnore: 'demo/**',
  grep,
  // The credentials come from server modules (test/e2e/tsconfig.json)
  tsconfig: './test/e2e/tsconfig.json',
  globalSetup: './test/e2e/support/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: ci,
  // None locally, so a flaky test shows. One in CI, and the job summary
  // names every test that needed it (support/flaky-reporter.ts).
  retries: ci ? 1 : 0,
  // A journey waits for background work several times
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [
    ...(ci ? [['github'] as ReporterDescription] : []),
    ['list'],
    ['html', { open: 'never' }],
    ['./test/e2e/support/flaky-reporter.ts'],
  ],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: remoteBaseUrl
    ? undefined
    : {
        // E2E_BUILD=skip starts the last build again: a quicker second
        // run, or a CI shard handed the build of its own job. It must
        // have been made by support/build.ts.
        command: [
          ...(process.env.E2E_BUILD === 'skip'
            ? []
            : ['pnpm exec tsx test/e2e/support/build.ts']),
          ...(onTigerBeetle
            ? [
                'pnpm exec tsx --conditions=react-server test/e2e/support/prepare.ts',
              ]
            : []),
          `pnpm start --port ${port}`,
        ].join(' && '),
        // A route that answers without the database, which the global
        // setup may still be building
        url: `${baseURL}/api/version`,
        env: appEnv,
        reuseExistingServer: false,
        timeout: 300_000,
      },
})
