import { expect, test, type Page } from '@playwright/test'

/**
 * How the landing page scrolls. A unit test cannot see this: the
 * browser does the scrolling, and only a real one shows whether it
 * glides or jumps.
 */

/** Runs a step in the page and reads where the page is while it scrolls. */
const positionsAfter = (page: Page, step: 'menu link' | 'back') =>
  page.evaluate(async (name) => {
    const seen: number[] = []
    let left = false
    if (name === 'back') {
      history.back()
    } else {
      document
        .querySelector<HTMLAnchorElement>('header a[href="#engineers"]')!
        .click()
      left = true
    }
    const end = performance.now() + 1200
    while (performance.now() < end) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      // Before the landing page is back there is nothing to read
      left ||= document.querySelector('#engineers') !== null
      if (left) seen.push(Math.round(window.scrollY))
    }
    return [...new Set(seen)]
  }, step)

test.beforeEach(async ({ page }) => {
  // Not a visit to count: the page's analytics are not loaded
  await page.route('**/_vercel/**', (route) => route.abort())
  await page.goto('/')
})

/**
 * Waits until the page's script runs. Until then a link within the page
 * works as any link does: it jumps. A click on a link that goes nowhere
 * tells.
 */
const readyToGlide = (page: Page) =>
  page.waitForFunction(() => {
    const link = document.createElement('a')
    link.href = '#'
    link.addEventListener('click', (event) => event.preventDefault())
    document.body.append(link)
    link.click()
    link.remove()
    return document.documentElement.style.scrollBehavior === 'smooth'
  })

test('a menu link glides to its part of the page', async ({ page }) => {
  await readyToGlide(page)
  const seen = await positionsAfter(page, 'menu link')
  expect(seen.length, `it was at ${seen.join(', ')}`).toBeGreaterThan(5)
  expect(seen.at(-1)).toBeGreaterThan(1000)
})

test('a menu link jumps for someone who asked for less motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const seen = await positionsAfter(page, 'menu link')
  expect(seen).toHaveLength(1)
  expect(seen[0]).toBeGreaterThan(1000)
})

test('Back opens the page where it was, without gliding through it', async ({
  page,
}) => {
  await page.evaluate(() => window.scrollTo(0, 1500))
  await page
    .getByRole('link', { name: 'Try the demo' })
    .evaluate((link: HTMLAnchorElement) => link.click())
  await expect(
    page.getByRole('heading', { level: 1, name: 'Try the demo' })
  ).toBeVisible()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)

  const seen = await positionsAfter(page, 'back')
  expect(seen.at(-1)).toBe(1500)
  // The top at most, and never the way down
  expect(seen.filter((y) => y > 0)).toEqual([1500])
})
