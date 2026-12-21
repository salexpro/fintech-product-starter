import type { BrowserContext, Page } from '@playwright/test'

import { fillSignIn } from '../support/personas'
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
  '/app/business',
  '/app/settings/security',
]

const OPS_PAGES = [
  '/ops',
  '/ops/kyc',
  '/ops/kyb',
  '/ops/holds',
  '/ops/travel-rule',
  '/ops/transfers',
  '/ops/reconciliation',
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

/**
 * A stand-in for the analytics script, which only the hosting platform
 * serves. It does with a page what the real one does: sends a view for
 * each one the app reports through window.va, those queued before it
 * loaded included, and, unless its tag says not to, one more for every
 * change of address.
 */
const ANALYTICS_STAND_IN = `(() => {
  const script = document.currentScript
  const view = (props) =>
    fetch('/_vercel/insights/view', {
      method: 'POST',
      body: JSON.stringify({ ...props, href: location.href }),
      keepalive: true,
    })
  const queued = window.vaq || []
  window.va = (event, props) => {
    if (event === 'pageview') view(props)
  }
  for (const [event, props] of queued) window.va(event, props)
  if (script && script.dataset.disableAutoTrack === '1') return
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method]
    history[method] = function (...args) {
      const result = original.apply(this, args)
      view({ path: location.pathname })
      return result
    }
  }
  view({ path: location.pathname })
})()`

test('going from the landing page into the app within one page load takes no analytics along', async ({
  page,
}) => {
  // Each request, with the address the window showed when it went out
  const sent: { url: URL; on: string }[] = []
  let fullLoads = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest()) fullLoads += 1
    sent.push({ url: new URL(request.url()), on: new URL(page.url()).pathname })
  })
  await page.route('**/_vercel/insights/script.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: ANALYTICS_STAND_IN })
  )
  await page.route('**/_vercel/insights/view', (route) =>
    route.fulfill({ status: 204 })
  )

  await test.step('the landing page counts a view', async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect
      .poll(() =>
        sent.some(
          ({ url, on }) =>
            url.pathname === '/_vercel/insights/view' && on === '/'
        )
      )
      .toBe(true)
  })
  const loadsOfTheLanding = fullLoads

  await test.step('Jordan goes on to sign in and into the app, with no full load', async () => {
    // The landing page has no link to sign-in yet, so the app's router
    // takes the step a link would
    await page.evaluate(() =>
      (
        window as unknown as { next: { router: { push(href: string): void } } }
      ).next.router.push('/sign-in')
    )
    await expect(page).toHaveURL(/\/sign-in$/)
    await fillSignIn(page, 'jordan')
    await expect(page).toHaveURL(/\/app$/)
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Transfers' })
      .click()
    await expect(page).toHaveURL(/\/app\/transfers$/)
    await page.waitForLoadState('networkidle')
    expect(fullLoads).toBe(loadsOfTheLanding)
  })

  await test.step('no analytics went out once the address left the landing page', async () => {
    const leaked = sent
      .filter(({ url, on }) => on !== '/' && isAnalytics(url))
      .map(({ url, on }) => `${url.pathname} on ${on}`)
    expect(leaked).toEqual([])
  })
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
