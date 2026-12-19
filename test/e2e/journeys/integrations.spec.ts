import type { Page } from '@playwright/test'

import { freshCode } from '../support/personas'
import { expect, test } from '../support/test'

/**
 * The integrations area of the ops console, as an admin uses it: a key
 * whose secret is shown once and then revoked, and a webhook endpoint
 * with its signing secret. A reviewer does not see the area at all.
 * Nothing here ends a transfer, so no webhook is sent.
 */

const KEY_TEXT = /^ak_[a-z0-9]{12}_[A-Za-z0-9_-]{43}$/
const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9+/]{43}=$/

/** Answers the step-up dialog with a fresh code of the person's own. */
async function verifyAs(page: Page, code: Promise<string>) {
  const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
  await dialog
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await code)
  await expect(dialog).toBeHidden()
}

test('an admin makes a key, sees its secret once and revokes it, and adds a webhook endpoint', async ({
  signedIn,
  request,
}) => {
  const morgan = await signedIn('morgan')
  await morgan.goto('/ops/integrations')
  await expect(
    morgan.getByRole('heading', { level: 1, name: 'Integrations' })
  ).toBeVisible()

  const key =
    await test.step('Morgan makes a key, behind a fresh code, and sees its secret once', async () => {
      await morgan
        .getByRole('textbox', { name: 'Name' })
        .fill('Accounting system')
      await morgan.getByRole('button', { name: 'Make the key' }).click()
      await verifyAs(morgan, freshCode('morgan'))
      const field = morgan.getByRole('textbox', { name: /^The key ak_/ })
      await expect(field).toHaveValue(KEY_TEXT)
      const text = await field.inputValue()
      await expect(
        morgan
          .getByRole('table', { name: 'API keys, newest first' })
          .getByRole('link', { name: 'Accounting system' })
      ).toBeVisible()
      return text
    })

  await test.step('the key reads the partner API, and opens nothing else', async () => {
    const bearer = { Authorization: `Bearer ${key}` }
    const transfers = await request.get('/api/partner/v1/transfers', {
      headers: bearer,
    })
    expect(transfers.status(), await transfers.text()).toBe(200)
    // It was made for transfers only
    const events = await request.get('/api/partner/v1/events', {
      headers: bearer,
    })
    expect(events.status()).toBe(403)
    const ops = await request.get('/api/ops/v1/api-keys', { headers: bearer })
    expect(ops.status()).toBe(401)
  })

  await test.step('the secret is gone once the page is left', async () => {
    await morgan.reload()
    await expect(
      morgan.getByRole('textbox', { name: /^The key ak_/ })
    ).toHaveCount(0)
    await expect(morgan.getByRole('main')).not.toContainText(key)
    await morgan.getByRole('link', { name: 'Accounting system' }).click()
    await expect(
      morgan.getByRole('heading', { level: 1, name: 'Accounting system' })
    ).toBeVisible()
    await expect(morgan.getByRole('main')).not.toContainText(key)
  })

  await test.step('Morgan revokes it, with no code, and it stops at once', async () => {
    await morgan.getByRole('button', { name: 'Revoke', exact: true }).click()
    const confirm = morgan.getByRole('dialog', { name: 'Revoke this key?' })
    await confirm.getByRole('button', { name: 'Revoke', exact: true }).click()
    await expect(
      morgan
        .getByRole('main')
        .getByText('Revoked. The key opens nothing from now on.')
    ).toBeVisible()
    const after = await request.get('/api/partner/v1/transfers', {
      headers: { Authorization: `Bearer ${key}` },
    })
    expect(after.status()).toBe(401)
  })

  await test.step('Morgan adds a webhook endpoint and sees its signing secret once', async () => {
    await morgan.goto('/ops/integrations')
    await morgan
      .getByRole('textbox', { name: 'URL' })
      .fill('https://hooks.example.org/payments')
    await morgan.getByRole('button', { name: 'Add the endpoint' }).click()
    // Another scope than the key's, so another code
    await verifyAs(morgan, freshCode('morgan'))
    await expect(
      morgan.getByRole('textbox', { name: 'Signing secret' })
    ).toHaveValue(WEBHOOK_SECRET)
    const endpoints = morgan.getByRole('table', {
      name: 'Webhook endpoints, newest first',
    })
    await endpoints
      .getByRole('link', { name: 'https://hooks.example.org/payments' })
      .click()
    await expect(
      morgan.getByRole('heading', { level: 1, name: 'hooks.example.org' })
    ).toBeVisible()
    await expect(morgan.getByText('Nothing was sent here yet')).toBeVisible()
    await expect(
      morgan.getByRole('button', { name: 'Pause', exact: true })
    ).toBeEnabled()
  })
})

test('a reviewer does not see the integrations area', async ({ signedIn }) => {
  const riley = await signedIn('riley')
  await riley.goto('/ops')
  const console = riley.getByRole('navigation', { name: 'Console' })
  await expect(console.getByRole('link', { name: 'Holds' })).toBeVisible()
  await expect(console.getByRole('link', { name: 'Integrations' })).toHaveCount(
    0
  )

  await riley.goto('/ops/integrations')
  await expect(
    riley.getByText('You do not have access to this area')
  ).toBeVisible()
  await expect(
    riley.getByRole('heading', { name: 'Integrations' })
  ).toHaveCount(0)

  for (const path of ['/api/ops/v1/api-keys', '/api/ops/v1/webhooks']) {
    const response = await riley.request.get(path)
    expect(response.status(), path).toBe(403)
  }
})
