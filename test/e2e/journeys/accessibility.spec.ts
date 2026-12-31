import type { Page } from '@playwright/test'

import { atEachWidth, expectNoViolations, WIDTHS } from '../support/axe'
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
  // Some parts of a page ask for themselves: check what a person reads,
  // not the loading placeholders
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await expectNoViolations(page, path)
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
  '/app/more',
  '/app/settings/security',
]

const OPS_PAGES = [
  '/ops',
  '/ops/kyc',
  '/ops/kyb',
  '/ops/holds',
  '/ops/travel-rule',
  '/ops/transfers',
  '/ops/reconciliation',
  '/ops/orders',
  '/ops/conversions',
  '/ops/alerts',
  '/ops/outbox',
  '/ops/ledger',
  '/ops/audit',
  '/ops/users',
  '/ops/integrations',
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
      // As a customer who has nothing yet, and has not started onboarding
      await check(await signedIn('sam'), [
        '/app',
        '/app/deposit',
        '/app/trade/ACME',
        '/app/onboarding',
      ])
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

test('the ledger page with the ledger in TigerBeetle', async ({ signedIn }) => {
  const riley = await signedIn('riley')
  // This app has its ledger in Postgres, so the answer is changed on its way
  const journal = {
    foundAt: '2026-03-02T09:00:00.000Z',
    reference: 'b5d7c1e2-0000-4000-8000-000000000001',
  }
  await riley.route('**/api/ops/v1/ledger/health', async (route) => {
    const response = await route.fetch()
    const tigerBeetle = {
      comparedAt: '2026-03-02T09:20:00.000Z',
      differences: [
        {
          type: 'only_in_tigerbeetle',
          description: 'Postgres has no record of it.',
          whatToDo: 'Look for a dead event of the record in the outbox.',
          count: 1,
          journals: [{ ...journal, kind: 'withdrawal.settled', isStuck: true }],
        },
        {
          type: 'orphaned_lock',
          description: 'A request was lost after it had locked money.',
          whatToDo: 'Nothing, for the first ten minutes.',
          count: 120,
          journals: [
            { ...journal, kind: 'withdrawal.locked', isStuck: false },
            { ...journal, kind: 'trade.buy.locked', isStuck: true },
          ],
        },
      ],
    }
    const body = { ...(await response.json()), balanced: false, tigerBeetle }
    await route.fulfill({ response, json: body })
  })
  await riley.goto('/ops/ledger')
  // The page comes with the answer of the server. This one asks from here
  await riley.getByRole('button', { name: 'Check again' }).click()
  await expect(
    riley.getByRole('heading', { name: 'Only in TigerBeetle: 1 journal' })
  ).toBeVisible()
  await atEachWidth(riley, 'the ledger page with the ledger in TigerBeetle')
})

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
