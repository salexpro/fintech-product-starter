import {
  BACKGROUND,
  requestDeposit,
  sendOnboardingToReviewer,
  statusOf,
} from '../support/flows'
import { expect, test } from '../support/test'

test('a new customer is checked, reviewed by a person, approved, and can then deposit', async ({
  signedIn,
}) => {
  const sam = await signedIn('sam')

  await test.step('Sam cannot move money yet, and the form leads to where that changes', async () => {
    await sam.goto('/app/deposit')
    await expect(
      sam.getByRole('button', { name: 'Deposit', exact: true })
    ).toBeDisabled()
    await sam.getByRole('link', { name: 'Verify your identity' }).click()
    await expect(sam).toHaveURL(/\/app\/onboarding$/)
  })

  await test.step('Sam answers the questions, and finishes the check, which cannot decide and asks for a person', () =>
    sendOnboardingToReviewer(sam))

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
