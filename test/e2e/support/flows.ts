import { expect, type Page } from '@playwright/test'

import type { PersonaKey } from '~domain/demo/personas'

import { freshCode } from './personas'

/**
 * Steps that several journeys take, written as a person takes them:
 * through the screens, never through the database.
 */

/** How long a journey waits for background work to move something on. */
export const BACKGROUND = { timeout: 30_000 }

/**
 * The status pill at the top of a record's page: where a transfer, an
 * order or a hold stands.
 */
export function statusOf(page: Page) {
  return page.getByRole('main').locator('span[data-status]').first()
}

/**
 * Asks for a deposit from the first linked account and ends on the
 * transfer's own page. Returns the transfer's id.
 */
export async function requestDeposit(page: Page, amount: string) {
  await page.goto('/app/deposit')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'From' }).click()
  await page.getByRole('option', { name: /^Everyday checking/ }).click()
  await page.getByRole('button', { name: 'Deposit', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  return page.url().split('/').pop() as string
}

/** A deposit that has arrived: asked for, and waited for on its page. */
export async function depositAndWait(page: Page, amount: string) {
  const id = await requestDeposit(page, amount)
  await expect(statusOf(page)).toHaveText('Completed', BACKGROUND)
  return id
}

/**
 * Asks for a bank withdrawal to the first linked account. The app asks
 * for a fresh code from the authenticator app before it sends anything,
 * and gets one. Ends on the transfer's own page and returns its id.
 */
export async function requestWithdrawal(
  page: Page,
  who: PersonaKey,
  amount: string
) {
  await page.goto('/app/withdraw')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'To' }).click()
  await page.getByRole('option', { name: /^Everyday checking/ }).click()
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
  await expect(dialog.getByText('to send a withdrawal')).toBeVisible()
  await dialog
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await freshCode(who))
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  return page.url().split('/').pop() as string
}

/** A transfer as the customer's API answers it. */
export async function transferOf(page: Page, id: string) {
  const response = await page.request.get(`/api/v1/transfers/${id}`)
  expect(response.status()).toBe(200)
  const { transfer } = (await response.json()) as {
    transfer: { state: string; final: boolean }
  }
  return transfer
}
