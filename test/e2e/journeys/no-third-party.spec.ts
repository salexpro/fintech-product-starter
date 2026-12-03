import type { BrowserContext, Page } from '@playwright/test'

import { baseURL } from '../support/settings'
import { expect, test } from '../support/test'

/**
 * The product and the ops console load nothing from another host, and
 * no analytics at all: what a customer or a member of staff does there
 * stays between them and the app. Analytics are on for this run
 * (support/settings.ts), so the landing page shows that the check
 * would catch them.
 */

const CUSTOMER_PAGES = [
  '/app',
  '/app/transfers',
  '/app/deposit',
  '/app/withdraw',
  '/app/trade',
  '/app/trade/ACME',
  '/app/orders',
  '/app/convert',
  '/app/onboarding',
  '/app/settings/security',
]

const OPS_PAGES = [
  '/ops',
  '/ops/kyc',
  '/ops/holds',
  '/ops/transfers',
  '/ops/orders',
  '/ops/conversions',
  '/ops/outbox',
  '/ops/ledger',
  '/ops/audit',
  '/ops/users',
]

/** Vercel's analytics, which the app serves from its own host. */
const isAnalytics = (url: URL) => url.pathname.startsWith('/_vercel/')

/** Every address the windows of this context ask for, from now on. */
function recordRequests(context: BrowserContext): URL[] {
  const seen: URL[] = []
  context.on('request', (request) => {
    const url = new URL(request.url())
    // Inline data never leaves the browser
    if (url.protocol !== 'data:' && url.protocol !== 'blob:') seen.push(url)
  })
  return seen
}

async function visit(page: Page, paths: string[]) {
  for (const path of paths) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // Whatever the page loads once it is up, such as a script that is
    // added after hydration, has gone out by the time the network rests
    await page.waitForLoadState('networkidle')
  }
}

function offenders(seen: URL[]) {
  const own = new URL(baseURL).origin
  return seen
    .filter((url) => url.origin !== own || isAnalytics(url))
    .map((url) => url.href)
}

test('the landing page loads analytics, so the check below would see them', async ({
  page,
}) => {
  const seen = recordRequests(page.context())
  await visit(page, ['/'])
  expect(seen.filter(isAnalytics).length).toBeGreaterThan(0)
})

test('the customer pages ask no other host for anything, and load no analytics', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const seen = recordRequests(page.context())
  await visit(page, CUSTOMER_PAGES)
  expect(seen.length).toBeGreaterThan(CUSTOMER_PAGES.length)
  expect(offenders(seen)).toEqual([])
})

test('the ops console asks no other host for anything, and loads no analytics', async ({
  signedIn,
}) => {
  const page = await signedIn('morgan')
  const seen = recordRequests(page.context())
  await visit(page, OPS_PAGES)
  expect(seen.length).toBeGreaterThan(OPS_PAGES.length)
  expect(offenders(seen)).toEqual([])
})
