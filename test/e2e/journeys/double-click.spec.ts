import type { Locator, Page, Request } from '@playwright/test'

import { inDollars } from '../support/flows'
import { expect, test } from '../support/test'

/**
 * A money button pressed twice in a hurry, by a person who is not sure
 * the first press took, makes one transfer and not two.
 */

/** Fills the deposit form, and records every request it sends. */
async function depositForm(page: Page, amount: string) {
  const sent: Request[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'POST' && pathname === '/api/v1/deposits') {
      sent.push(request)
    }
  })
  await page.goto('/app/deposit')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'From' }).click()
  await page.getByRole('option', { name: /^Everyday checking/ }).click()
  return {
    button: page.getByRole('button', {
      name: `Deposit ${inDollars(amount)}`,
      exact: true,
    }),
    sent,
  }
}

/** After both presses: one transfer of this amount, whatever was sent. */
async function expectOneTransfer(page: Page, sent: Request[], amount: string) {
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  // Every request that went out has had its answer
  await Promise.all(sent.map((request) => request.response()))
  expect(sent.length).toBeGreaterThan(0)
  // A second request, if one went out, would be the same request
  const keys = sent.map((request) => request.headers()['idempotency-key'])
  expect(new Set(keys).size).toBe(1)

  // Newest first, so a second transfer would be on the first page
  await page.goto('/app/transfers')
  const ofThisAmount = page.getByRole('main').getByRole('link', {
    name: new RegExp(`^Deposit .* \\$${amount.replace('.', '\\.')} `),
  })
  await expect(ofThisAmount).toHaveCount(1)
}

test('a double-click on Deposit makes one transfer', async ({ signedIn }) => {
  const page = await signedIn('jordan')
  const { button, sent } = await depositForm(page, '31.47')
  await button.dblclick()
  await expectOneTransfer(page, sent, '31.47')
})

test('two presses in the same frame, before the button can show it is busy, make one transfer', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const { button, sent } = await depositForm(page, '31.48')
  await pressTwiceAtOnce(button)
  await expectOneTransfer(page, sent, '31.48')
})

/** Two clicks in one task: React has no chance to render in between. */
async function pressTwiceAtOnce(button: Locator) {
  await button.evaluate((element: HTMLButtonElement) => {
    element.click()
    element.click()
  })
}
