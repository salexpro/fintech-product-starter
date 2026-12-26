import type { Page } from '@playwright/test'

import { WIDTHS } from '../support/axe'
import { buyAtMarket, depositAndWait } from '../support/flows'
import { expect, test } from '../support/test'

/**
 * The app on a phone: the tabs under the thumb instead of the links at
 * the top, and pages that only ever scroll up and down.
 */

const PHONE = { width: 390, height: 844 }
test.use({ viewport: PHONE })

/** How far a page can be pushed to the side, in pixels. */
const sideways = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )

test('no page scrolls sideways on the smallest phone, with a full account and with an empty one', async ({
  signedIn,
}) => {
  const jordan = await signedIn('jordan')
  const transferId = await depositAndWait(jordan, '1500.00')
  const orderId = await buyAtMarket(jordan, 'ACME', '2')
  const sam = await signedIn('sam')

  const pages: [Page, string[]][] = [
    [
      jordan,
      [
        '/app',
        '/app/transfers',
        `/app/transfers/${transferId}`,
        '/app/deposit',
        '/app/withdraw',
        '/app/trade',
        '/app/trade/ACME',
        '/app/orders',
        `/app/orders/${orderId}`,
        '/app/convert',
        '/app/more',
        '/app/settings/security',
      ],
    ],
    [sam, ['/app', '/app/transfers', '/app/deposit', '/app/onboarding']],
  ]
  for (const [page, paths] of pages) {
    await page.setViewportSize(WIDTHS[0].viewport)
    for (const path of paths) {
      await page.goto(path)
      await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
      expect.soft(await sideways(page), path).toBe(0)
    }
  }
})

// The last one in this file: it ends Jordan's session
test('the tabs at the bottom lead to every place of the app, and say where a person is', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  await page.goto('/app')
  // One of the two is on screen: the links in the header are for a desktop
  const tabs = page.getByRole('navigation', { name: 'Main' })
  await expect(tabs).toHaveCount(1)
  const current = tabs.locator('[aria-current="page"]')
  const isOn = async (tab: string, title: string | RegExp) => {
    await expect(
      page.getByRole('heading', { level: 1, name: title })
    ).toBeVisible()
    await expect(current).toHaveText(tab)
    const box = (await tabs.boundingBox())!
    expect(box.y + box.height).toBe(PHONE.height)
  }

  await test.step('each tab opens its place', async () => {
    for (const tab of ['Transfers', 'Trade', 'Convert', 'More']) {
      await tabs.getByRole('link', { name: tab }).click()
      await isOn(tab, tab)
    }
    await tabs.getByRole('link', { name: 'Home' }).click()
    await isOn('Home', /^Hello, Jordan$/)
  })

  await test.step('a page inside a place keeps its tab, however far down it is', async () => {
    await tabs.getByRole('link', { name: 'Trade' }).click()
    await page.getByRole('link', { name: /^Acme Robotics/ }).click()
    await expect(page).toHaveURL(/\/app\/trade\/ACME$/)
    await isOn('Trade', /^Acme Robotics/)
    await page.getByRole('button', { name: /^Buy/ }).scrollIntoViewIfNeeded()
    await isOn('Trade', /^Acme Robotics/)
  })

  await test.step('what has no tab is under More, and so is the way out', async () => {
    await tabs.getByRole('link', { name: 'More' }).click()
    await page.getByRole('link', { name: 'Security' }).click()
    await isOn('More', 'Security')
    await tabs.getByRole('link', { name: 'More' }).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/sign-in/)
  })
})
