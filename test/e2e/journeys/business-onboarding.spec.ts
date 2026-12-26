import type { Page } from '@playwright/test'

import { atEachWidth } from '../support/axe'
import { BACKGROUND, choose, requestDeposit, statusOf } from '../support/flows'
import { expect, test } from '../support/test'

const next = (page: Page) =>
  page.getByRole('button', { name: 'Next', exact: true }).click()

/** Opens the one application in the queue as a member of staff. */
async function openReview(page: Page, business: string) {
  await page.goto('/ops/kyb')
  await page.getByRole('link', { name: business, exact: true }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: business })
  ).toBeVisible()
}

test('a business is checked, changed when a reviewer asks, approved, and can then deposit', async ({
  signedIn,
}) => {
  const sam = await signedIn('sam')
  const riley = await signedIn('riley')
  const waiting = sam.getByRole('heading', {
    name: 'A reviewer is looking at your application',
  })

  await test.step('Sam says the account is for a business', async () => {
    await sam.goto('/app/onboarding')
    await expect(
      sam.getByRole('heading', { name: 'Who is this account for?' })
    ).toBeVisible()
    await atEachWidth(sam, 'the question who the account is for')
    await sam.getByRole('link', { name: 'For a business' }).click()
    await expect(sam).toHaveURL(/\/app\/business$/)
  })

  await test.step('Sam chooses a company, saves, and finds it again', async () => {
    await choose(sam, 'Company', 'Example Bakery Lda')
    await atEachWidth(sam, 'the company step')
    await sam.getByRole('button', { name: 'Save for later' }).click()
    await expect(
      sam.getByRole('heading', { name: 'Finish your business application' })
    ).toBeVisible()
    // The account is a business now: the page of a person leads here
    await sam.goto('/app/onboarding')
    await expect(sam).toHaveURL(/\/app\/business$/)
    await expect(sam.getByRole('combobox', { name: 'Company' })).toHaveText(
      'Example Bakery Lda'
    )
  })

  await test.step('Sam adds the people behind it and sends', async () => {
    await next(sam)
    await choose(sam, 'Country you live in', 'Portugal')
    await choose(sam, 'Why you may act for the business', 'I am a director')
    await choose(sam, 'Your share', '60%')
    await choose(
      sam,
      'Do you hold, or have you held, a senior public office?',
      'No'
    )
    await atEachWidth(sam, 'the applicant step')
    await next(sam)
    await sam.getByRole('button', { name: 'Add a person' }).click()
    const second = sam.getByRole('group', { name: 'Person 1' })
    await choose(sam, 'Name', 'Viktor Dane')
    await choose(sam, 'Their share', '40%')
    await choose(
      sam,
      'Do they hold, or have they held, a senior public office?',
      'No'
    )
    await expect(second).toBeVisible()
    await expect(
      sam.getByText('Shares listed, with yours: 100%.')
    ).toBeVisible()
    await atEachWidth(sam, 'the people step')
    await sam.getByRole('button', { name: 'Send for checking' }).click()
    await expect(waiting).toBeVisible(BACKGROUND)
    await atEachWidth(sam, 'an application with a reviewer')
  })

  await test.step('Riley cannot approve while a check failed, and asks for a change', async () => {
    await openReview(riley, 'Example Bakery Lda')
    await expect(
      riley.getByText('The check failed for Viktor Dane.')
    ).toBeVisible()
    await expect(riley.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await atEachWidth(riley, 'a business application')
    await riley.getByRole('button', { name: 'Ask for a change' }).click()
    const dialog = riley.getByRole('dialog', {
      name: 'Ask the applicant for a change?',
    })
    await choose(
      riley,
      'What to look at again',
      'The people, their shares and roles'
    )
    await dialog.getByRole('button', { name: 'Ask for it' }).click()
    await expect(statusOf(riley)).toHaveText('Change asked for')
  })

  await test.step('Sam reads which part, never who, and puts someone else', async () => {
    await expect(
      sam.getByRole('heading', { name: 'We need you to change something' })
    ).toBeVisible(BACKGROUND)
    await expect(sam.getByText(/failed/i)).toHaveCount(0)
    await choose(sam, 'Name', 'Marta Sol')
    await sam.getByRole('button', { name: 'Send for checking' }).click()
    await expect(waiting).toBeVisible(BACKGROUND)
  })

  await test.step('Riley sees who was taken off, says why it is fine, and approves', async () => {
    await openReview(riley, 'Example Bakery Lda')
    await expect(
      riley.getByText('Viktor Dane was taken off the list.')
    ).toBeVisible()
    await riley.getByRole('button', { name: 'Approve' }).click()
    const dialog = riley.getByRole('dialog', { name: 'Approve this business?' })
    await choose(
      riley,
      'Why it is approved all the same',
      'The details were confirmed another way'
    )
    await atEachWidth(riley, 'the approve dialog of a business')
    await dialog.getByRole('button', { name: 'Approve' }).click()
    await expect(statusOf(riley)).toHaveText('Approved')
  })

  await test.step("Sam's page learns of it by itself, and the business deposits", async () => {
    await expect(
      sam.getByRole('heading', { name: 'Your business is verified' })
    ).toBeVisible(BACKGROUND)
    await atEachWidth(sam, 'the record of a verified business')
    await requestDeposit(sam, '25.00')
    await expect(statusOf(sam)).toHaveText('Processing')
  })
})
