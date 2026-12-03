import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

import { requestDeposit } from '../support/flows'
import { expect, test } from '../support/test'

/**
 * The automated accessibility checks (axe) on the pages people use
 * most, at the width of a small phone and of a desktop. They find what
 * a machine can: names, roles, contrast, landmarks, structure. Keyboard
 * use and screen reader reading still need a person.
 */

const WIDTHS = [
  { name: 'phone', viewport: { width: 320, height: 640 } },
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
] as const

/** Every rule axe has for WCAG 2.2 at levels A and AA, and its best practices. */
const RULES = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
  'best-practice',
]

/** Opens a page, waits for its content, and runs the checks on it. */
async function check(page: Page, path: string) {
  // The console home writes how long things waited in words, from the
  // browser's clock. Frozen, the page reads the same while it is checked.
  if (path === '/ops') await page.clock.setFixedTime(new Date())
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Lists and balances load after the page: check what a person reads,
  // not the loading placeholders
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)

  const { violations, passes } = await new AxeBuilder({ page })
    .withTags(RULES)
    .analyze()
  // The rules ran on the page, and not on an empty document
  expect(passes.length).toBeGreaterThan(0)
  // One line per problem and element, so a failure reads on its own
  const found = violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `${violation.id} (${violation.impact}): ${violation.help} at ${node.target.join(' ')}`
    )
  )
  const width = page.viewportSize()?.width
  expect(found, `axe on ${path} at ${width} px`).toEqual([])
}

const CUSTOMER_PAGES = [
  '/app',
  '/app/transfers',
  '/app/deposit',
  '/app/withdraw',
  '/app/trade',
  '/app/trade/ACME',
  '/app/orders',
  '/app/convert',
  '/app/settings/security',
]

const OPS_PAGES = [
  '/ops',
  '/ops/kyc',
  '/ops/holds',
  '/ops/transfers',
  '/ops/orders',
  '/ops/conversions',
  '/ops/outbox',
  '/ops/ledger',
  '/ops/audit',
  '/ops/users',
]

for (const { name, viewport } of WIDTHS) {
  test.describe(`at ${name} width`, () => {
    // Every window of these tests, signed in or not, opens at this size
    test.use({ viewport })

    test('the landing page', async ({ page }) => {
      await check(page, '/')
    })

    test('sign-in', async ({ page }) => {
      await check(page, '/sign-in')
    })

    for (const path of CUSTOMER_PAGES) {
      test(`the customer's ${path}`, async ({ signedIn }) => {
        await check(await signedIn('jordan'), path)
      })
    }

    test('a transfer', async ({ signedIn }) => {
      const page = await signedIn('jordan')
      const id = await requestDeposit(page, '20.00')
      await check(page, `/app/transfers/${id}`)
    })

    test('onboarding, for a customer who has not started', async ({
      signedIn,
    }) => {
      await check(await signedIn('sam'), '/app/onboarding')
    })

    for (const path of OPS_PAGES) {
      test(`the ops console's ${path}`, async ({ signedIn }) => {
        await check(await signedIn('morgan'), path)
      })
    }

    test('a transfer in the ops console', async ({ signedIn }) => {
      const id = await requestDeposit(await signedIn('jordan'), '21.00')
      await check(await signedIn('morgan'), `/ops/transfers/${id}`)
    })
  })
}
