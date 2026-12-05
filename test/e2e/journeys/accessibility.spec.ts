import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

import {
  BACKGROUND,
  buyAtMarket,
  convertToAcusd,
  depositAndWait,
  pauseEventType,
  requestDeposit,
  requestWithdrawal,
  sendOnboardingToReviewer,
  statusOf,
} from '../support/flows'
import { openCodeStep } from '../support/personas'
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

/**
 * Opens each page, waits for its content, and runs the checks on it.
 * A page with a problem fails the test once all of them were checked,
 * so one run lists every problem.
 */
async function check(page: Page, paths: string[]) {
  for (const path of paths) {
    await test.step(path, () => checkOne(page, path))
  }
}

async function checkOne(page: Page, path: string) {
  // The console home writes how long things waited in words, from the
  // browser's clock. Frozen, the page reads the same while it is checked.
  if (path === '/ops') await page.clock.setFixedTime(new Date())
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Lists and balances load after the page: check what a person reads,
  // not the loading placeholders
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await expectNoViolations(page, path)
}

/** Runs the checks on the page as it is now, a dialog open included. */
async function expectNoViolations(page: Page, what: string) {
  // A dialog that is still fading in has colours no one reads: wait
  // for every animation that ends to have ended. A spinner's never does.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getComputedTiming().endTime === Infinity
      )
  )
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
  expect.soft(found, `axe on ${what} at ${width} px`).toEqual([])
}

/** The checks on what the page shows now, at each width in turn. */
async function atEachWidth(page: Page, what: string) {
  for (const { viewport } of WIDTHS) {
    await page.setViewportSize(viewport)
    await expectNoViolations(page, what)
  }
}

/** Opens each page and checks it at each width. */
async function checkAtEachWidth(page: Page, paths: string[]) {
  for (const path of paths) {
    await test.step(path, async () => {
      await page.setViewportSize(WIDTHS[0].viewport)
      await checkOne(page, path)
      await page.setViewportSize(WIDTHS[1].viewport)
      await expectNoViolations(page, path)
    })
  }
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

    test('the landing page, sign-in and a missing page', async ({ page }) => {
      await check(page, ['/', '/sign-in', '/no-such-page'])
    })

    test('the customer pages', async ({ signedIn }) => {
      const jordan = await signedIn('jordan')
      const transferId = await requestDeposit(jordan, '20.00')
      await check(jordan, [...CUSTOMER_PAGES, `/app/transfers/${transferId}`])
      // Onboarding as a customer who has not started it
      await check(await signedIn('sam'), ['/app/onboarding'])
    })

    test('the ops console', async ({ signedIn }) => {
      // The outbox screen names its oldest pending event in a sentence,
      // with a link. With transfer.created paused, the deposit's first
      // event waits, so the screen shows that sentence on every run.
      const runAgain = await pauseEventType(
        await signedIn('morgan'),
        'morgan',
        'transfer.created'
      )
      const transferId = await requestDeposit(await signedIn('jordan'), '21.00')
      const morgan = await signedIn('morgan')
      await morgan.goto('/ops/outbox')
      await expect(
        morgan.getByText('The oldest pending event has waited')
      ).toBeVisible()
      await check(morgan, [...OPS_PAGES, `/ops/transfers/${transferId}`])
      await runAgain()
    })
  })
}

test('records and dialogs, at both widths', async ({ signedIn, browser }) => {
  const jordan = await signedIn('jordan')
  await depositAndWait(jordan, '1000.00')
  const orderId = await buyAtMarket(jordan, 'ACME', '2')
  const conversionId = await convertToAcusd(jordan, '50.00')

  await test.step('the dialog that asks for a code', async () => {
    // Cents that end in 66: screening holds it, for the hold page below
    await requestWithdrawal(jordan, 'jordan', '43.66', () =>
      atEachWidth(jordan, 'the step-up dialog')
    )
    await expect(statusOf(jordan)).toHaveText('In review', BACKGROUND)
  })

  await checkAtEachWidth(jordan, [
    `/app/orders/${orderId}`,
    `/app/convert?conversion=${conversionId}`,
  ])

  await test.step('an application in review', async () => {
    await sendOnboardingToReviewer(await signedIn('sam'))
  })

  const riley = await signedIn('riley')
  await test.step('the identity application and its approve dialog', async () => {
    await riley.goto('/ops/kyc')
    await riley.getByRole('link', { name: 'Sam Patel', exact: true }).click()
    await expect(riley).toHaveURL(/\/ops\/kyc\/[\w-]+$/)
    const application = new URL(riley.url()).pathname
    await checkAtEachWidth(riley, [application])

    await riley
      .getByRole('region', { name: 'Decision' })
      .getByRole('button', { name: 'Approve' })
      .click()
    const confirm = riley.getByRole('dialog', {
      name: 'Approve this application?',
    })
    await expect(confirm).toBeVisible()
    await atEachWidth(riley, 'the approve dialog')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
  })

  await test.step('a hold', async () => {
    await riley.goto('/ops/holds')
    await riley.getByRole('link', { name: '$43.66', exact: true }).click()
    await expect(riley).toHaveURL(/\/ops\/holds\/[\w-]+$/)
    await checkAtEachWidth(riley, [new URL(riley.url()).pathname])
  })

  await checkAtEachWidth(await signedIn('morgan'), [
    `/ops/orders/${orderId}`,
    `/ops/conversions/${conversionId}`,
  ])

  await test.step('the code step of sign-in', async () => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      await openCodeStep(page, 'avery')
      await atEachWidth(page, 'the sign-in code step')
    } finally {
      await context.close()
    }
  })
})
