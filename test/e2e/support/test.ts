import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from '@playwright/test'

import type { PersonaKey } from '~domain/demo/personas'

import { resetDatabase } from './database'
import { forgetSessions, sessionOf } from './personas'
import { cronSecret, remoteBaseUrl } from './settings'

export { expect }

interface Fixtures {
  /**
   * A new browser window signed in as a persona, with the options of
   * the test (its viewport, for one). The first call for a persona in
   * a spec file signs in through the form, and later ones reuse that
   * session.
   */
  signedIn: (key: PersonaKey) => Promise<Page>
  /**
   * One run of background work through POST /api/cron/tick, with the
   * secret, as the scheduled workflow runs it in production.
   */
  tick: () => Promise<void>
  /** Starts each spec file from the seeded database. */
  freshDatabase: void
}

/**
 * Stops a test that changes data before it does anything, when the run
 * points at a deployment. The config runs only the smoke tests then,
 * and this holds if a filter on the command line asks for more.
 */
function localOnly(what: string) {
  if (remoteBaseUrl) {
    throw new Error(
      `${what} works only against the test server this run starts, and E2E_BASE_URL points it at ${remoteBaseUrl}. Against a deployment, run the smoke tests only: pnpm test:smoke.`
    )
  }
}

/**
 * The spec file the database was last reset for. The files run one at
 * a time in one worker (playwright.config.ts), so the first test of
 * each file resets it. A worker that starts again after a failure
 * resets it once more before its next test.
 */
let resetFor: string | undefined

export const test = base.extend<Fixtures>({
  freshDatabase: [
    // Playwright reads the fixtures a fixture needs from this pattern
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide, testInfo) => {
      localOnly('Resetting the database')
      // Each file resets the one database, so two at once would wipe
      // each other's data
      if (testInfo.config.workers > 1) {
        throw new Error(
          `These tests share one database and run one at a time, and this run has ${testInfo.config.workers} workers. Run them with one, as playwright.config.ts does.`
        )
      }
      if (resetFor !== testInfo.file) {
        await resetDatabase()
        forgetSessions()
        resetFor = testInfo.file
      }
      await provide()
    },
    { auto: true },
  ],

  signedIn: async ({ browser }, provide) => {
    const opened: BrowserContext[] = []
    await provide(async (key) => {
      localOnly('Signing in')
      const storageState = await sessionOf(browser, key)
      // The test's options, such as its viewport, apply here too
      const context = await browser.newContext({ storageState })
      opened.push(context)
      return context.newPage()
    })
    for (const context of opened) await context.close()
  },

  tick: async ({ request }, provide) => {
    await provide(async () => {
      localOnly('The tick')
      const response = await request.post('/api/cron/tick', {
        headers: { Authorization: `Bearer ${cronSecret}` },
      })
      expect(response.status(), await response.text()).toBe(200)
    })
  },
})
