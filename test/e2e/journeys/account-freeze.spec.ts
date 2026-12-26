import { randomUUID } from 'node:crypto'

import { atEachWidth } from '../support/axe'
import {
  BACKGROUND,
  choose,
  depositAndWait,
  enterFreshCode,
  releaseHold,
  requestWithdrawal,
  statusOf,
} from '../support/flows'
import { freshCode, persona, signInOnPage } from '../support/personas'
import { expect, test } from '../support/test'

// One account that was taken over: found and frozen, looked at by its
// customer, and let go on by two people. Each test goes on from the one
// before.
test.describe.configure({ mode: 'serial' })

const jordan = persona('jordan')
/** Cents that end in 66 are held, so it is under way until somebody decides. */
const HELD = '57.66'
let transferId: string

test('Riley finds an account by email and freezes it alone, and its sessions are over', async ({
  signedIn,
}) => {
  const customer = await signedIn('jordan')
  await depositAndWait(customer, '600.00')
  transferId = await requestWithdrawal(customer, 'jordan', HELD)
  await expect(statusOf(customer)).toHaveText('In review', BACKGROUND)

  const riley = await signedIn('riley')
  await test.step('by the address they call from, in any case', async () => {
    await riley.goto('/ops')
    await riley
      .getByRole('navigation', { name: 'Console' })
      .getByRole('link', { name: 'Customers', exact: true })
      .click()
    const search = riley.getByRole('textbox', {
      name: 'Email, name or customer id',
    })
    // A part of an address finds nobody, and is not even asked
    await search.fill('jordan@')
    await search.press('Enter')
    await expect(riley.getByText(/^Type a whole email address/)).toBeVisible()
    await search.fill(jordan.email.toUpperCase())
    await search.press('Enter')
    await expect(
      riley.getByRole('table', { name: 'The customers that match, by name' })
    ).toBeVisible()
    await atEachWidth(riley, 'the customers a search found')
    await riley.getByRole('link', { name: jordan.name, exact: true }).click()
  })

  await test.step('sees the money, and what a freeze would stop', async () => {
    await expect(
      riley.getByRole('heading', { level: 1, name: jordan.name })
    ).toBeVisible()
    await expect(statusOf(riley)).toHaveText('Active')
    await expect(riley.getByRole('region', { name: 'Money' })).toContainText(
      '$600.00'
    )
    await expect(
      riley.getByRole('region', { name: 'Under way' })
    ).toContainText('After a freeze a release does not send it.')
    // The card of the limits loads by itself
    await expect(riley.getByText('Sent in 24 hours')).toBeVisible()
    await atEachWidth(riley, 'the page of a customer')
  })

  await test.step('freezes it, with a reason and a code for this account alone', async () => {
    await riley.getByRole('button', { name: 'Freeze', exact: true }).click()
    const confirm = riley.getByRole('dialog', {
      name: `Freeze the account of ${jordan.name}?`,
    })
    await expect(confirm).toContainText('One thing under way stops.')
    await atEachWidth(riley, 'the dialog that asks why')
    await choose(riley, 'Why it is frozen', 'The customer says it was not them')
    await confirm.getByRole('button', { name: 'Freeze', exact: true }).click()
    await enterFreshCode(
      riley,
      'riley',
      'Freeze an account',
      async (dialog) => {
        await expect(dialog).toContainText(jordan.email)
        await expect(dialog).toContainText('The customer says it was not them')
      }
    )
    await expect(statusOf(riley)).toHaveText('Frozen')
    await expect(
      riley
        .getByRole('region', { name: 'Account' })
        .getByText(/^Frozen\. Nothing leaves the account any more\./)
    ).toBeVisible()
    await expect(
      riley.getByRole('region', { name: 'Under way' })
    ).toContainText('A release does not send it now.')
    await atEachWidth(riley, 'the page of a frozen account')
  })

  await test.step('whoever was in there is out', async () => {
    await customer.goto('/app/transfers')
    await expect(customer).toHaveURL(/\/sign-in/)
  })
})

/** Every kind of page the customer has. */
const PAGES = [
  '/app',
  '/app/transfers',
  '/app/deposit',
  '/app/withdraw',
  '/app/trade',
  '/app/trade/ACME',
  '/app/orders',
  '/app/convert',
  '/app/settings/security',
  '/app/more',
]
const PAUSED =
  'Your account is paused. You can see everything and move nothing. Contact support.'

test('the customer signs in again, sees everything, and is told on every page that it is paused', async ({
  page,
}) => {
  await signInOnPage(page, 'jordan')
  const main = page.getByRole('main')
  for (const path of PAGES) {
    await page.goto(path)
    // The first words of the page, whatever it is about
    const line = main.getByText(/^Your account is paused\./).first()
    await expect(line, path).toBeVisible()
    await expect(line, path).toHaveText(PAUSED)
    // Never why. It may be a case
    await expect(main, path).not.toContainText(/frozen|not them|taken over/i)
  }

  await page.goto('/app')
  // Everything is there to be seen, what waits included
  await expect(main).toContainText('$600.00')
  await atEachWidth(page, 'the home of a paused account')
  await page.goto('/app/withdraw')
  await expect(page.getByRole('textbox', { name: 'Amount' })).toBeDisabled()
  await atEachWidth(page, 'a closed form of a paused account')

  // The server's rule, and not only the screen's
  const sources = await page.request.get('/api/v1/funding-sources')
  const { fundingSources } = (await sources.json()) as {
    fundingSources: { id: string }[]
  }
  const refused = await page.request.post('/api/v1/deposits', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { amount: '20.00', fundingSourceId: fundingSources[0].id },
  })
  expect(((await refused.json()) as { code: string }).code).toBe(
    'ACCOUNT_RESTRICTED'
  )
})

test('two people let it go on, and what was on its way does not leave by that', async ({
  browser,
  signedIn,
  tick,
}) => {
  const morgan = await signedIn('morgan')
  await test.step('Morgan finds the frozen account and asks', async () => {
    await morgan.goto('/ops/customers')
    await choose(morgan, 'Status', 'Frozen')
    await morgan.getByRole('link', { name: jordan.name, exact: true }).click()
    await expect(
      morgan.getByText(
        /^Frozen by Riley Chen on .+\. The customer says it was not them\./
      )
    ).toBeVisible()
    await morgan.getByRole('button', { name: 'Ask to let it go on' }).click()
    const confirm = morgan.getByRole('dialog', {
      name: `Ask to let the account of ${jordan.name} go on?`,
    })
    await choose(
      morgan,
      'Why it may go on',
      'We reached the customer and know it is them'
    )
    await confirm.getByRole('button', { name: 'Ask to let it go on' }).click()
    await enterFreshCode(morgan, 'morgan', 'Ask to let an account go on')
    await expect(
      morgan
        .getByRole('region', { name: 'Account' })
        .getByText('Asked. Nothing has changed yet', { exact: false })
    ).toBeVisible()
    await expect(statusOf(morgan)).toHaveText('Frozen')
    await atEachWidth(morgan, 'a frozen account somebody asked about')
  })

  const riley = await signedIn('riley')
  await test.step('Riley approves, and is told what to ask first', async () => {
    await riley.goto(morgan.url())
    await riley.getByRole('link', { name: 'Open the request' }).click()
    await expect(
      riley.getByText(/Ask how it is sure that only the customer can sign in/)
    ).toBeVisible()
    await riley.getByRole('button', { name: 'Approve' }).click()
    await riley
      .getByRole('dialog', { name: 'Approve this request?' })
      .getByRole('button', { name: 'Approve' })
      .click()
    // Whatever the dialog of the code is called
    const code = riley.getByRole('textbox', { name: 'Authenticator code' })
    await code.fill(await freshCode('riley'))
    await expect(statusOf(riley)).toHaveText('Approved')
    await riley.getByRole('link', { name: 'Open the customer' }).click()
    await expect(statusOf(riley)).toHaveText('Active')
    await expect(riley.getByRole('region', { name: 'Timeline' })).toContainText(
      'Asked for by Morgan Diaz, approved by Riley Chen.'
    )
  })

  await test.step('a release does not send the payment that waited', async () => {
    await riley.goto(`/ops/transfers/${transferId}`)
    await riley.getByRole('link', { name: 'Open the hold' }).click()
    await releaseHold(riley, 'riley', {
      label: 'Release',
      amount: `$${HELD}`,
      reason: 'Known counterparty',
    })
    await expect(statusOf(riley)).toHaveText('Released')
    await riley.goto(`/ops/transfers/${transferId}`)
    await expect(async () => {
      await tick()
      await riley.reload()
      await expect(statusOf(riley)).toHaveText('Parked', { timeout: 1_000 })
    }).toPass({ ...BACKGROUND, intervals: [1_000, 2_000] })
  })

  await test.step('and the customer has the app back', async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await signInOnPage(page, 'jordan')
    await page.goto('/app/withdraw')
    await expect(page.getByRole('textbox', { name: 'Amount' })).toBeEnabled()
    await expect(page.getByText(/^Your account is paused/)).toHaveCount(0)
    await context.close()
  })
})
