import { defineConfig, devices } from '@playwright/test'

import { demo } from './test/e2e/support/settings'

/**
 * The end-to-end tests of demo mode: the app as the public demo runs
 * it, with DEMO_MODE on, a throwaway AUTH_SECRET and a world built by
 * one call to the reset route (test/e2e/support/demo-setup.ts).
 *
 *   pnpm test:e2e:demo
 *
 * It runs test/e2e/demo and the smoke tests, which on a demo also open
 * /demo. The journeys of the product run with demo mode off, in
 * playwright.config.ts. Both build into .next, so each run builds its
 * own; E2E_BUILD=skip starts the last build again, which must then be
 * this run's.
 */
const ci = Boolean(process.env.CI)

export default defineConfig({
  testDir: './test/e2e',
  testMatch: ['demo/**/*.spec.ts', 'smoke.spec.ts'],
  tsconfig: './test/e2e/tsconfig.json',
  globalSetup: './test/e2e/support/demo-setup.ts',
  // The tests share one demo database, and one of them resets it
  workers: 1,
  fullyParallel: false,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [
    ...(ci ? [['github'] as const] : []),
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report-demo' }],
    ['./test/e2e/support/flaky-reporter.ts'],
  ],
  outputDir: 'test-results-demo',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: demo.baseURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      process.env.E2E_BUILD === 'skip'
        ? `pnpm start --port ${demo.port}`
        : `pnpm exec tsx test/e2e/support/build.ts --demo && pnpm start --port ${demo.port}`,
    url: `${demo.baseURL}/api/version`,
    env: demo.appEnv,
    reuseExistingServer: false,
    timeout: 300_000,
  },
})
