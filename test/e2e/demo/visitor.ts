import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test'

/**
 * A visitor to the public demo, as the tests of demo mode need one.
 *
 * The demo counts writes and sign-ins per network address, and every
 * request here comes from this machine. Each visitor sends its own
 * made-up address in x-forwarded-for, as the platform's proxy would, so
 * that the budget one test spends is not another's. The addresses are
 * IPv6, from the range kept for documentation, which no real network
 * uses.
 *
 * An address is used once in a run. The counts outlive a test, and a
 * reset keeps them, so a retry that came back to an address an earlier
 * test used could find its budget spent. A retry runs in a new worker
 * and the counter below starts again there, so the worker's index is
 * part of the address. Both go in the first 64 bits, which is what the
 * limits count an IPv6 address by.
 */

let lastVisitor = 0
const opened: BrowserContext[] = []

/** A browser window with an address of its own. */
export async function visitor(
  browser: Browser,
  options: BrowserContextOptions = {}
): Promise<BrowserContext> {
  lastVisitor += 1
  const worker = test.info().workerIndex.toString(16)
  const context = await browser.newContext({
    ...options,
    extraHTTPHeaders: {
      'x-forwarded-for': `2001:db8:${worker}:${lastVisitor.toString(16)}::1`,
    },
  })
  opened.push(context)
  return context
}

/** For afterEach: closes the windows of the test. */
export async function closeVisitors() {
  for (const context of opened.splice(0)) await context.close()
}

/**
 * Another visitor, who is the same Jordan, turns all the ACUSD there is into
 * dollars, as anybody on the demo can.
 */
export async function spendTheAcusd(browser: Browser) {
  const { request } = await visitor(browser)
  await request.post('/api/demo/sign-in', { data: { persona: 'jordan' } })
  for (;;) {
    const { balances } = (await (
      await request.get('/api/v1/balances')
    ).json()) as { balances: { asset: { code: string }; available: string }[] }
    const has = balances.find(({ asset }) => asset.code === 'ACUSD')!.available
    // The most the demo converts at once, and whole cents
    const cents = Math.min(Math.floor(Number(has) * 100), 2_000_00)
    if (cents === 0) return
    const converted = await request.post('/api/v1/conversions', {
      headers: { 'idempotency-key': crypto.randomUUID() },
      data: { direction: 'burn', amount: (cents / 100).toFixed(2) },
    })
    expect(converted.status()).toBe(201)
  }
}

/** Where a window asks why a hold is released. */
export const whyReleased = (page: Page) =>
  page.getByRole('combobox', { name: 'Why it is released' })

/** Picks the reason in the window that the button on the page opens. */
export async function pickWhy(page: Page, reason: string) {
  await whyReleased(page).click()
  await page.getByRole('option', { name: reason, exact: true }).click()
}

/** Goes on from that window to the code. */
export const confirmRelease = (page: Page) =>
  page
    .getByRole('dialog')
    .filter({ has: whyReleased(page) })
    .getByRole('button', { name: /^(Release|Ask to release)$/ })
    .click()

/** Says why a hold is released, and goes on to the code. */
export async function sayWhy(page: Page) {
  await pickWhy(page, 'Known counterparty')
  await confirmRelease(page)
}

/**
 * Uses the code the demo offers in the window that asks for one. The
 * window is named after what the code is for, such as "Send 25.00 ACUSD",
 * so it is found by the field for the code.
 */
export async function enterCode(page: Page) {
  const dialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('textbox', { name: 'Authenticator code' }) })
  await dialog.getByRole('button', { name: 'Use this code' }).click()
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click()
  await expect(dialog).toBeHidden()
}
