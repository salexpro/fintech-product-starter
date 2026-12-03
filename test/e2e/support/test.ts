import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from '@playwright/test'

import type { PersonaKey } from '~domain/demo/personas'

import { resetDatabase } from './database'
import { forgetSessions, sessionOf } from './personas'
import { cronSecret } from './settings'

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
  /** Starts each spec file from the seeded demo database. */
  freshDatabase: void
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
      const response = await request.post('/api/cron/tick', {
        headers: { Authorization: `Bearer ${cronSecret}` },
      })
      expect(response.status(), await response.text()).toBe(200)
    })
  },
})
