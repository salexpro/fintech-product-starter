import { expect, test, type Browser, type Page } from '@playwright/test'

import { expectNoViolations } from '../support/axe'
import { closeVisitors, visitor } from './visitor'

/**
 * How much may move, as a visitor to the demo meets it: the card beside
 * both forms, a deposit that arrived and a sale that filled, whose money
 * cannot leave yet. Every visitor is the same Jordan, and what one of them does is not in the way of the
 * next (docs/demo.md#limits-over-time).
 */

test.afterEach(closeVisitors)

/** Jordan, in a browser of one more visitor. */
async function jordan(browser: Browser): Promise<Page> {
  const page = await (await visitor(browser)).newPage()
  await page.goto('/demo')
  await page
    .getByRole('button', { name: 'Continue as Jordan', exact: true })
    .click()
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  return page
}

/** Waits until the form is live, and runs the checks on the page. */
async function expectAccessible(page: Page, what: string) {
  await expect(page.getByLabel('Amount', { exact: true })).toBeEnabled()
  await page.waitForLoadState('networkidle')
  await expectNoViolations(page, what)
}

const card = (page: Page) =>
  page.getByRole('heading', { name: 'Your limits' }).locator('..')

test('shows how far the limits are used, and keeps a new deposit from leaving', async ({
  browser,
}) => {
  const page = await jordan(browser)
  await page.goto('/app/withdraw')
  // What the world sent yesterday counts, as the list beside it shows it
  const day = card(page).getByText(/^\$[1-9][\d,.]* of \$10,000\.00$/)
  await expect(day).toBeVisible()
  await expect(card(page)).not.toContainText('take back')
  await expectAccessible(page, 'the withdrawal form with the limits')

  await page.goto('/app/deposit')
  await expect(card(page)).toContainText('of $25,000.00')
  await expectAccessible(page, 'the deposit form with the limits')
  await page.getByLabel('Amount', { exact: true }).fill('500')
  await page.getByRole('combobox').click()
  await page.getByRole('option').first().click()
  await page.getByRole('button', { name: 'Deposit $500.00' }).click()
  await expect(page).toHaveURL(/\/app\/transfers\//)
  await expect(page.getByText('Completed').first()).toBeVisible({
    timeout: 60_000,
  })

  await page.goto('/app/withdraw')
  await expect(card(page)).toContainText(
    'Your bank can still take back $500.00 of what you deposited. You can trade and convert what is left of it, and it cannot all leave before '
  )

  // The next visitor is the same Jordan, and none of it is theirs
  const next = await jordan(browser)
  await next.goto('/app/withdraw')
  await expect(card(next)).toContainText('of $10,000.00')
  await expect(card(next)).not.toContainText('take back')
})

test('keeps the money of a sale from leaving until it settles, and says so', async ({
  browser,
}) => {
  const page = await jordan(browser)
  await page.goto('/app/trade/ACME')
  /** A figure of a list, by its label. */
  const figure = (label: string) =>
    page
      .getByRole('term')
      .filter({ hasText: new RegExp(`^${label}$`) })
      .locator('xpath=following-sibling::*[1]')
  await expect(figure('Average price')).toHaveText(/^\$\d+\.\d{2}$/)
  await expect(figure('Gain')).toHaveText(/\$[\d,.]+ \([+−]?[\d.]+%\)$/)
  const average = await figure('Average price').innerText()
  await expectNoViolations(page, 'a share, with what it has cost')

  await page.getByRole('tab', { name: 'Sell' }).click()
  await page.getByRole('textbox', { name: 'Shares' }).fill('1')
  await page.getByRole('button', { name: 'Sell 1 ACME', exact: true }).click()
  await expect(page.getByText('Filled in full.')).toBeVisible({
    timeout: 60_000,
  })
  const proceeds = await figure('Proceeds').innerText()

  await page.goto('/app/withdraw')
  await expect(card(page)).toContainText(
    `${proceeds} from shares you sold has not settled yet. You can trade and convert what is left of it, and it cannot all leave before `
  )
  await expect(page.getByText(/^Can leave now [\d,.]+ USD/)).toBeVisible()
  await expect(
    page.getByText(
      /Another \$[\d,.]+ can leave from .+, when the broker has paid for shares you sold\.$/
    )
  ).toBeVisible()
  await expectAccessible(page, 'the withdrawal form after a sale')

  // A sale does not change what the others have cost
  await page.goto('/app/trade/ACME')
  await expect(figure('Average price')).toHaveText(average)

  // The next visitor is the same Jordan, and may send all there is
  const next = await jordan(browser)
  await next.goto('/app/withdraw')
  await expect(card(next)).toContainText('of $10,000.00')
  await expect(card(next)).not.toContainText('not settled')
})
