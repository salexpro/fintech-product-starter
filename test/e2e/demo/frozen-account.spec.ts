import { expect, test, type Page } from '@playwright/test'

import { expectNoViolations } from '../support/axe'
import { statusOf } from '../support/flows'
import { closeVisitors, enterCode, visitor } from './visitor'

// The one account of the demo that is frozen, from both sides: what its
// customer sees, and how a visitor lets it go on and freezes it again. The
// world is one for every spec of this run, so the test leaves it as it was.

test.afterEach(closeVisitors)

/** Goes to the demo page and on as somebody else. */
async function continueAs(page: Page, firstName: string) {
  await page.goto('/demo')
  await page
    .getByRole('button', { name: `Continue as ${firstName}`, exact: true })
    .click()
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
}

const paused = (page: Page) =>
  page.getByRole('main').getByText(/^Your account is paused\./)

/** The page of Casey, by the way a visitor finds it. */
async function openCasey(page: Page) {
  await page
    .getByRole('navigation', { name: 'Console' })
    .getByRole('link', { name: 'Customers', exact: true })
    .click()
  await page.getByRole('link', { name: 'Casey Wells', exact: true }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Casey Wells' })
  ).toBeVisible()
}

/** Presses the button of the account, picks a reason and gives the code. */
async function act(page: Page, button: string, reason: string) {
  await page
    .getByRole('region', { name: 'Account' })
    .getByRole('button', { name: button, exact: true })
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: reason, exact: true }).click()
  await dialog.getByRole('button', { name: button, exact: true }).click()
  await enterCode(page)
}

test('the frozen account is there from both sides, and can be let go on and frozen again', async ({
  browser,
}) => {
  const page = await (await visitor(browser)).newPage()

  await test.step('Casey sees everything, and that the account is paused', async () => {
    await continueAs(page, 'Casey')
    await expect(paused(page)).toBeVisible()
    // The send that stopped is there, and nobody says why
    await expect(page.getByRole('main')).toContainText('480.00 ACUSD')
    await expect(page.getByRole('main')).not.toContainText(/frozen|stranger/i)
    await expectNoViolations(page, 'the home of a paused account')

    // It was stopped, and its page says no more than that it was not sent
    const stopped = page
      .getByRole('link')
      .filter({ hasText: '480.00 ACUSD' })
      .filter({ hasText: 'Stopped' })
    await page.goto('/app/transfers')
    await stopped.click()
    await expect(statusOf(page)).toHaveText('Stopped')
    await expect(
      page.getByText(/^This payment is stopped and has not been sent\./)
    ).toBeVisible()
    await expectNoViolations(page, 'a payment that a freeze stopped')

    await page.goto('/app/withdraw')
    await expect(paused(page)).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Amount' })).toBeDisabled()
  })

  await test.step('Morgan finds the story on one page, and asks to let it go on', async () => {
    await continueAs(page, 'Morgan')
    await openCasey(page)
    await expect(statusOf(page)).toHaveText('Frozen')
    // The address a stranger left, what is gone and what was stopped
    await expect(
      page.getByRole('region', { name: 'Saved addresses' })
    ).toContainText('New wallet')
    await expect(
      page.getByRole('region', { name: 'Past activity' })
    ).toContainText('Withdrawal of 350.00 ACUSD')
    await expect(page.getByRole('region', { name: 'Under way' })).toContainText(
      'Nothing was sent. It waits for a person to decide.'
    )
    await expectNoViolations(page, 'the page of the frozen account')
    await act(
      page,
      'Ask to unfreeze',
      'We reached the customer and know it is them'
    )
    await expect(
      page.getByRole('link', { name: 'Open the request' })
    ).toBeVisible()
  })

  await test.step('Riley approves, and freezes it again for the next visitor', async () => {
    await continueAs(page, 'Riley')
    await openCasey(page)
    await page.getByRole('link', { name: 'Open the request' }).click()
    await page.getByRole('button', { name: 'Approve' }).click()
    await page
      .getByRole('dialog', { name: 'Approve this request?' })
      .getByRole('button', { name: 'Approve' })
      .click()
    await enterCode(page)
    await expect(statusOf(page)).toHaveText('Approved')
    await page.getByRole('link', { name: 'Open the customer' }).click()
    await expect(statusOf(page)).toHaveText('Active')
    await act(page, 'Freeze', 'The customer says it was not them')
    await expect(statusOf(page)).toHaveText('Frozen')
  })
})

test('the account of a person every visitor needs stays open, and the page says where to try it', async ({
  browser,
}) => {
  const page = await (await visitor(browser)).newPage()
  await continueAs(page, 'Riley')
  await page
    .getByRole('navigation', { name: 'Console' })
    .getByRole('link', { name: 'Customers', exact: true })
    .click()
  await page.getByRole('link', { name: 'Jordan Lee', exact: true }).click()
  const account = page.getByRole('region', { name: 'Account' })
  await expect(account.getByRole('button', { name: 'Freeze' })).toBeDisabled()
  await expect(account).toContainText('Try it on Casey Wells')
})
