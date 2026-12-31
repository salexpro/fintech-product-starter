import type { Page } from '@playwright/test'

import {
  depositAndWait,
  enterFreshCode,
  requestWithdrawal,
} from '../support/flows'
import { dollars } from '../support/money'
import { persona } from '../support/personas'
import { expect, test } from '../support/test'

// How a page opens: whole, with its data, and read ahead for somebody who is
// about to press its link. And what must not follow from that: a page from
// before a payment, or a customer's page written down as opened by somebody
// who only passed its link.

// One after the other: the money of the first test is there in the others.
test.describe.configure({ mode: 'serial' })

const jordan = persona('jordan')

const title = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true })

const menu = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })

/**
 * Waits until a page was read ahead as a whole, and not only its outline,
 * which comes first and has nothing of the page in it.
 */
const wholePage = (page: Page, path: RegExp) =>
  page.waitForResponse(
    (response) =>
      path.test(new URL(response.url()).pathname) &&
      !response.request().headers()['next-router-prefetch'] &&
      !response.request().headers()['next-router-segment-prefetch']
  )

/** The browser's own reads of the API stop here. Its writes go on. */
const stopReads = (page: Page) =>
  page.route(/\/api\/(ops\/)?v1\//, (route) =>
    route.request().method() === 'GET' ? route.abort() : route.fallback()
  )

test('a page comes whole, and nothing in it still loads', async ({
  signedIn,
}) => {
  const customer = await signedIn('jordan')
  await depositAndWait(customer, '300.00')
  await requestWithdrawal(customer, 'jordan', '21.66')

  await test.step('for a customer, in the HTML already', async () => {
    const page = await (await customer.request.get('/app/transfers')).text()
    // The data for the scripts is in there too, and nobody sees that
    const html = page.replace(/<script[\s\S]*?<\/script>/g, '')
    expect(html).toContain('300.00')
    expect(html).not.toContain('aria-busy="true"')
  })

  await test.step('for staff, with no more asked of the API', async () => {
    const riley = await signedIn('riley')
    await stopReads(riley)
    await riley.goto('/ops/holds')
    await expect(riley.getByRole('main')).toContainText('$21.66')
  })
})

test('a page is read when somebody stops at its link, and a press asks for nothing more', async ({
  signedIn,
}) => {
  const customer = await signedIn('jordan')
  await customer.goto('/app')
  const read = wholePage(customer, /^\/app\/transfers$/)
  await menu(customer, 'Transfers').hover()
  await (await read).finished()

  await customer.route(/\/app\/transfers(\?|$)/, (route) => route.abort())
  await stopReads(customer)
  await menu(customer, 'Transfers').click()
  await expect(title(customer, 'Transfers')).toBeVisible()
  await expect(customer.getByRole('main')).toContainText('$300.00')
})

test('a page from before a payment is not shown after it', async ({
  signedIn,
}) => {
  const customer = await signedIn('jordan')
  await customer.goto('/app')
  const latest = customer
    .getByRole('main')
    .getByRole('link', { name: /^Withdrawal/ })
  const before = await latest.count()

  // From link to link, so the browser keeps the pages it has seen
  await customer
    .getByRole('main')
    .getByRole('link', { name: 'Withdraw', exact: true })
    .click()
  await customer.getByRole('textbox', { name: 'Amount' }).fill('12.34')
  await customer.getByRole('combobox', { name: 'To' }).click()
  await customer.getByRole('option', { name: /^Everyday checking/ }).click()
  const send = `Withdraw ${dollars('12.34')}`
  await customer.getByRole('button', { name: send, exact: true }).click()
  await enterFreshCode(customer, 'jordan', send)
  await expect(customer).toHaveURL(/\/app\/transfers\/[\w-]+$/)

  // The form is empty again, so what is beside it has to say that it went out
  await customer.goBack()
  await expect(title(customer, 'Withdraw')).toBeVisible()
  await expect(
    customer
      .getByRole('main')
      .getByRole('link', { name: /^Withdrawal/ })
      .first()
  ).toContainText('12.34')

  // Only the page itself can know of it now
  await stopReads(customer)
  await menu(customer, 'Home').click()
  await expect(title(customer, 'Hello, Jordan')).toBeVisible()
  await expect(latest).toHaveCount(before + 1)
  await expect(latest.first()).toContainText('12.34')
})

test('stopping at the link of a customer is not written down as opening their page', async ({
  signedIn,
}) => {
  const morgan = await signedIn('morgan')
  const opened = async () => {
    const answer = await morgan.request.get(
      '/api/ops/v1/audit?action=customers.customer.viewed'
    )
    return ((await answer.json()) as { entries: unknown[] }).entries.length
  }
  await morgan.goto('/ops/customers')
  const link = morgan.getByRole('link', { name: jordan.name, exact: true })
  const read = wholePage(morgan, /^\/ops\/customers\/[\w-]+$/)
  await link.hover()
  await link.focus()
  await (await read).finished()
  expect(await opened()).toBe(0)

  await link.click()
  await expect(title(morgan, jordan.name)).toBeVisible()
  await expect.poll(opened).toBe(1)
})
