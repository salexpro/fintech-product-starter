import type { Page } from '@playwright/test'

import { minutesPass } from '../support/database'
import { freshCode } from '../support/personas'
import { expect, test } from '../support/test'

/**
 * The stop that somebody forgot. Morgan stops background work, and nothing
 * fails: money only stands still. The app tells somebody all the same,
 * although the stop holds back everything else it does.
 */

const TITLE = 'Background work is stopped'

const alertOn = (page: Page) => page.getByRole('region', { name: TITLE })

/** Turns the emergency stop on or off as Morgan, with a fresh code. */
async function setStop(page: Page, turn: 'on' | 'off') {
  await page.goto('/ops/outbox')
  const name = `Turn ${turn} the emergency stop`
  await page
    .getByRole('button', { name: /emergency stop/i })
    .first()
    .click()
  const confirm = page.getByRole('dialog')
  await confirm.getByRole('combobox', { name: 'Why' }).click()
  await page.getByRole('option').last().click()
  await confirm.getByRole('button', { name }).click()
  await page
    .getByRole('dialog', { name: 'Verify it is you' })
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await freshCode('morgan'))
  await expect(
    page.getByRole('status').getByText(`The emergency stop is ${turn}`)
  ).toBeVisible()
}

test('a stop that was forgotten is told, taken by somebody, and over once it is off', async ({
  signedIn,
  tick,
}) => {
  const morgan = await signedIn('morgan')
  const riley = await signedIn('riley')

  await test.step('nothing is wrong at first', async () => {
    await tick()
    await riley.goto('/ops/alerts')
    await expect(riley.getByText('No alert is open')).toBeVisible()
  })

  await test.step('Morgan stops background work', () => setStop(morgan, 'on'))

  await test.step('half an hour later somebody is told, although nothing else runs', async () => {
    await minutesPass(31)
    await tick()
    await riley.reload()
    const alert = alertOn(riley)
    await expect(alert).toContainText('Nobody is on it.')
    await alert.getByText('Messages (1)').click()
    await expect(
      alert.getByText(/^Now: Background work is stopped/)
    ).toBeVisible()
    await expect(alert).toContainText('It began. Sent')
  })

  await test.step('Riley takes it, and Morgan sees who has it', async () => {
    await alertOn(riley)
      .getByRole('button', { name: /I'm on it/ })
      .click()
    await expect(alertOn(riley)).toContainText('Riley Chen has been on it')
    await morgan.goto('/ops/alerts')
    await expect(alertOn(morgan)).toContainText('Riley Chen has been on it')
    await expect(
      alertOn(morgan).getByRole('button', { name: /Take it over/ })
    ).toBeEnabled()
  })

  await test.step('it ends when the stop is off, and not before', async () => {
    await setStop(morgan, 'off')
    await minutesPass(5)
    await tick()
    await riley.reload()
    // Off, and it has to stay off for a while before it is called over
    await expect(alertOn(riley)).toBeVisible()
    await minutesPass(10)
    await tick()
    await riley.reload()
    await expect(riley.getByText('No alert is open')).toBeVisible()
    const past = riley
      .getByRole('table', { name: /Alerts that are over/ })
      .getByRole('row', { name: new RegExp(TITLE) })
    await expect(past).toContainText('Riley Chen')
    await past.getByText('Messages (2)').click()
    await expect(past).toContainText(
      /Over after \d+ minutes\. Background work runs again\./
    )
  })
})
