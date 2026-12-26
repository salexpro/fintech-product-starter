import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

import { AXE_RULES } from '../support/axe'
import { depositAndWait } from '../support/flows'
import { freshCode } from '../support/personas'
import { expect, test } from '../support/test'

/**
 * A passkey from end to end: added behind a code, used to sign in and to
 * send money, and removed. Playwright stands in for the device. It always
 * says that it checked the person, so what the server refuses is tested
 * in passkeys.integration.test.ts.
 */

async function expectNoViolations(page: Page, what: string) {
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every(
          (animation) =>
            animation.playState !== 'running' ||
            animation.effect?.getComputedTiming().endTime === Infinity
        )
    )
    const { violations } = await new AxeBuilder({ page })
      .withTags(AXE_RULES)
      .analyze()
    expect
      .soft(
        violations.map((violation) => `${violation.id}: ${violation.help}`),
        `axe on ${what} at ${width} px`
      )
      .toEqual([])
  }
}

/** The step-up dialog. For one payment it is named after the payment. */
const dialogOf = (page: Page, name = 'Verify it is you') =>
  page.getByRole('dialog', { name, exact: true })

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/sign-in/)
}

test('a passkey is added, signs in, sends money and is removed', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const device = page.context().credentials
  await device.install()
  await depositAndWait(page, '100.00')

  await test.step('add one, behind a code', async () => {
    await page.goto('/app/settings/security')
    await expect(page.getByText('No passkeys yet')).toBeVisible()
    await page.getByRole('button', { name: 'Add a passkey' }).click()
    await expect(dialogOf(page).getByText('to add a passkey')).toBeVisible()
    // Nothing to use yet
    await expect(
      dialogOf(page).getByRole('button', { name: 'Use a passkey' })
    ).toHaveCount(0)
    await dialogOf(page)
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await freshCode('jordan'))
    await expect(
      page.getByRole('main').getByText(/^Your passkey was added\./)
    ).toBeVisible()
    expect(await device.get()).toEqual([
      expect.objectContaining({ rpId: 'localhost' }),
    ])
  })

  await test.step('name it', async () => {
    await page.getByRole('button', { name: 'Rename Passkey' }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('Work laptop')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('listitem')).toContainText('Work laptop')
    await expectNoViolations(page, 'the security page with a passkey')
  })

  await test.step('sign in with it, and no code after', async () => {
    await signOut(page)
    await expect(
      page.getByRole('button', { name: 'Sign in with a passkey' })
    ).toBeVisible()
    await expectNoViolations(page, 'the sign-in page')
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(page).toHaveURL(/\/app$/)
  })

  await test.step('send money with it', async () => {
    await page.goto('/app/withdraw')
    await page.getByRole('textbox', { name: 'Amount' }).fill('12.00')
    await page.getByRole('combobox', { name: 'To' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page.getByRole('button', { name: 'Withdraw $12.00' }).click()
    const usePasskey = dialogOf(page, 'Withdraw $12.00').getByRole('button', {
      name: 'Use a passkey',
    })
    await expect(usePasskey).toBeFocused()
    await expectNoViolations(page, 'the step-up dialog with a passkey')
    await usePasskey.click()
    await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  })

  await test.step('remove it, and it signs nobody in', async () => {
    await page.goto('/app/settings/security')
    await page.getByRole('button', { name: 'Remove Work laptop' }).click()
    await page
      .getByRole('dialog', { name: 'Remove Work laptop?' })
      .getByRole('button', { name: 'Remove' })
      .click()
    await dialogOf(page).getByRole('button', { name: 'Use a passkey' }).click()
    await expect(page.getByText('No passkeys yet')).toBeVisible()

    // The device still has it, as the page says
    expect(await device.get()).toHaveLength(1)
    await signOut(page)
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(
      page.getByText('That passkey did not work. It may have been removed.')
    ).toBeVisible()
  })
})
