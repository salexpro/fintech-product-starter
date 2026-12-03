import type { Page } from '@playwright/test'

import { BACKGROUND, requestDeposit, statusOf } from '../support/flows'
import { expect, test } from '../support/test'

async function choose(page: Page, question: string, answer: string) {
  await page.getByRole('combobox', { name: question }).click()
  await page.getByRole('option', { name: answer, exact: true }).click()
}

test('a new customer is checked, reviewed by a person, approved, and can then deposit', async ({
  signedIn,
}) => {
  const sam = await signedIn('sam')

  await test.step('Sam cannot move money yet', async () => {
    await sam.goto('/app/deposit')
    await expect(
      sam.getByText(
        'Verify your identity first. Until then you cannot move money.'
      )
    ).toBeVisible()
    await expect(
      sam.getByRole('button', { name: 'Deposit', exact: true })
    ).toBeDisabled()
  })

  await test.step('Sam answers the questions and sends them', async () => {
    await sam.goto('/app/onboarding')
    await expect(sam.getByText('Not started').first()).toBeVisible()
    await choose(sam, 'Country you live in', 'Portugal')
    await choose(sam, 'Employment status', 'Employed')
    await choose(sam, 'Where your money comes from', 'Salary')
    await sam
      .getByRole('radiogroup', { name: /senior public office/ })
      .getByRole('radio', { name: 'No' })
      .check()
    await sam.getByRole('button', { name: 'Send for checking' }).click()
    // The identity check opens in background work the send kicked off
    await expect(
      sam.getByRole('link', { name: 'Finish the identity check' })
    ).toBeVisible(BACKGROUND)
  })

  await test.step('Sam finishes the check, which cannot decide and asks for a person', async () => {
    await sam.getByRole('link', { name: 'Finish the identity check' }).click()
    await expect(
      sam.getByText('Sandbox: this is not a real check')
    ).toBeVisible()
    await sam.getByRole('radio', { name: /^Send to a reviewer/ }).check()
    await sam.getByRole('button', { name: 'Finish the check' }).click()
    await expect(sam).toHaveURL(/\/app\/onboarding$/)
    await expect(
      sam.getByRole('heading', {
        name: 'A reviewer is looking at your application',
      })
    ).toBeVisible(BACKGROUND)
  })

  const riley = await signedIn('riley')
  await test.step('Riley finds the application in review and approves it', async () => {
    await riley.goto('/ops/kyc')
    await riley.getByRole('link', { name: 'Sam Patel', exact: true }).click()
    await expect(
      riley.getByRole('heading', { level: 1, name: 'Sam Patel' })
    ).toBeVisible()
    await expect(statusOf(riley)).toHaveText('In review')
    await riley
      .getByRole('region', { name: 'Decision' })
      .getByRole('button', { name: 'Approve' })
      .click()
    const confirm = riley.getByRole('dialog', {
      name: 'Approve this application?',
    })
    await confirm.getByRole('button', { name: 'Approve' }).click()
    await expect(statusOf(riley)).toHaveText('Approved')
  })

  await test.step("Sam's page learns of the approval by itself", async () => {
    await expect(
      sam.getByRole('heading', { name: 'Your identity is verified' })
    ).toBeVisible(BACKGROUND)
  })

  await test.step('Sam can now deposit', async () => {
    await requestDeposit(sam, '25.00')
    await expect(statusOf(sam)).toHaveText('Processing')
  })
})
