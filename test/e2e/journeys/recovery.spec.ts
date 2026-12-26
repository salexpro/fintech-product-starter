import type { Dialog, Page } from '@playwright/test'

import { siteConfig } from '~lib/site'
import {
  decodeStoredSecret,
  totpCode,
  totpStep,
} from '~server/auth/better-auth/totp'

import { atEachWidth } from '../support/axe'
import { endRecoveryHolds, mailTo } from '../support/database'
import { BACKGROUND, depositAndWait, enterFreshCode } from '../support/flows'
import { openCodeStep, persona } from '../support/personas'
import { expect, test } from '../support/test'

/**
 * Somebody who lost their phone gets back in with a backup code, and then,
 * having forgotten the password as well, with a link from a mail. They see
 * everything, and send nothing for a day.
 */

const main = (page: Page) => page.getByRole('main')
const signedIn = (page: Page) => page.getByRole('navigation', { name: 'Main' })

/** Reads the ten codes on the screen, and says that they are saved. */
async function saveCodes(page: Page): Promise<string[]> {
  const list = page.getByRole('list', { name: 'Backup codes' })
  await expect(list.getByRole('listitem')).toHaveCount(10)
  const codes = await list.getByRole('listitem').allTextContents()
  await page.getByRole('button', { name: 'I have saved them' }).click()
  return codes
}

/**
 * The codes are on this screen and nowhere else: a link, Back and a reload
 * each ask first, and whoever says no still has them. The browser asks for the
 * reload, and the page for the other two, which load nothing.
 */
async function staysWithTheCodes(page: Page) {
  const list = page.getByRole('list', { name: 'Backup codes' })
  const [first] = await list.getByRole('listitem').allTextContents()
  const asked: string[] = []
  const sayNo = async (dialog: Dialog) => {
    asked.push(dialog.type())
    await dialog.dismiss()
  }
  page.on('dialog', sayNo)
  await signedIn(page).getByRole('link').first().click()
  await expect.poll(() => asked).toEqual(['confirm'])
  await page.evaluate(() => history.back())
  await expect.poll(() => asked).toEqual(['confirm', 'confirm'])
  await page.evaluate(() => location.reload())
  await expect.poll(() => asked).toEqual(['confirm', 'confirm', 'beforeunload'])
  page.off('dialog', sayNo)
  await expect(list.getByRole('listitem').first()).toHaveText(first)
}

/** Sets up the app on the new phone, and answers with what that app shows. */
async function setUpNewApp(page: Page) {
  await page.getByRole('button', { name: 'Set up the new app' }).click()
  const key = page.getByText(/^([A-Z2-7]{4} )+[A-Z2-7]{1,4}$/)
  await expect(key).toBeVisible()
  const secret = decodeStoredSecret(
    `base32:${(await key.innerText()).replaceAll(' ', '')}`
  )
  const shown = () => totpCode(secret, totpStep(new Date()))
  await page
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await shown())
  return { shown, codes: await saveCodes(page) }
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/sign-in/)
}

test('somebody without their phone and their password gets back in, and nothing leaves', async ({
  signedIn: enterAs,
}) => {
  const page = await enterAs('jordan')
  await depositAndWait(page, '100.00')

  const codes =
    await test.step('make backup codes while all is well', async () => {
      // By a link, so that Back stays inside the app
      await signedIn(page).getByRole('link', { name: 'Security' }).click()
      await expect(
        page.getByText('You have no backup codes yet.')
      ).toBeVisible()
      await page.getByRole('button', { name: /^Make backup codes/ }).click()
      await enterFreshCode(page, 'jordan')
      await expect(
        page.getByRole('list', { name: 'Backup codes' })
      ).toBeVisible()
      await atEachWidth(page, 'the security page with new backup codes')
      await staysWithTheCodes(page)
      const made = await saveCodes(page)
      await expect(page.getByText('10 of 10 left.')).toBeVisible()
      await signOut(page)
      return made
    })

  const app =
    await test.step('sign in with one, and set up a new app', async () => {
      await openCodeStep(page, 'jordan')
      await page.getByRole('button', { name: 'Use a backup code' }).click()
      await expect(
        page.getByText(/^For 24 hours after this nothing can leave/)
      ).toBeVisible()
      await atEachWidth(page, 'the sign-in page with a backup code')
      await page.getByRole('textbox', { name: 'Backup code' }).fill(codes[4])
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.getByText(/^You are signed in\./)).toBeVisible()
      const made = await setUpNewApp(page)
      await expect(signedIn(page)).toBeVisible()
      return made
    })

  await test.step('nothing leaves, and the form says why before it asks for a code', async () => {
    await page.goto('/app/withdraw')
    const why = main(page).getByText(
      /^You got back into your account a short while ago\..*You can send \$[\d,.]+ from tomorrow at/
    )
    await expect(why).toBeVisible()
    await page.getByRole('textbox', { name: 'Amount' }).fill('10.00')
    await page.getByRole('combobox', { name: 'To' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    // The button names no amount that cannot go out
    await main(page)
      .getByRole('button', { name: 'Withdraw', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(why).toBeVisible()
    await expect(page).toHaveURL(/\/app\/withdraw$/)
    await signOut(page)
  })

  await test.step('the page says the same about every address', async () => {
    const ask = async (address: string) => {
      await page.getByRole('textbox', { name: 'Email' }).fill(address)
      await page.getByRole('button', { name: 'Send me a link' }).click()
      const answer = page.getByText(/^If there is an account for/)
      await expect(answer).toBeVisible()
      return (await answer.innerText()).replace(address, 'the address')
    }
    await page.getByRole('link', { name: 'Forgot your password?' }).click()
    await expect(page).toHaveURL(/\/forgot-password$/)
    await atEachWidth(page, 'the page for a forgotten password')
    const unknown = await ask('nobody@example.org')
    await page.getByRole('button', { name: 'Try another address' }).click()
    expect(await ask(persona('jordan').email)).toBe(unknown)
  })

  await test.step('set a new password from the mail, with a code of the new app', async () => {
    const { email } = persona('jordan')
    await expect
      .poll(async () => (await mailTo(email))?.subject, BACKGROUND)
      .toBe(`A new password for ${siteConfig.brand}`)
    const link = /https?:\S+#\S+/.exec((await mailTo(email))!.text)![0]
    await page.goto(link)
    await page
      .getByRole('textbox', { name: 'New password' })
      .fill('a new and longer password')
    await atEachWidth(page, 'the page for a new password')
    await page
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await app.shown())
    await page.getByRole('button', { name: 'Set new password' }).click()
    await expect(signedIn(page)).toBeVisible()
    // Used once. This tab knows what for, and any other finds a dead link
    await page.goto('about:blank')
    await page.goto(link)
    await expect(
      page.getByRole('heading', { name: 'Your password is changed' })
    ).toBeVisible()
    await atEachWidth(page, 'the page after a new password')
    const other = await page.context().newPage()
    await other.goto(link)
    await expect(
      other.getByText(/^This link does not work any more\./)
    ).toBeVisible()
    await other.close()
  })

  await test.step('a day later money leaves again', async () => {
    await endRecoveryHolds()
    await page.goto('/app/withdraw')
    await page.getByRole('textbox', { name: 'Amount' }).fill('10.00')
    await page.getByRole('combobox', { name: 'To' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page
      .getByRole('button', { name: 'Withdraw $10.00', exact: true })
      .click()
    await expect(
      page.getByRole('dialog', { name: 'Withdraw $10.00', exact: true })
    ).toBeVisible()
  })
})
