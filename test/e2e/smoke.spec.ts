import { expect, test, type APIRequestContext } from '@playwright/test'
import { readdirSync } from 'node:fs'
import { join, sep } from 'node:path'

import { SMOKE_TAG } from './support/settings'

/**
 * A quick look that a deployment is up. These tests only read: they
 * sign nobody in and change nothing, so they are safe to run against
 * production. The smoke workflow runs them there after each push to
 * main (.github/workflows/smoke.yml), and they run with the journeys
 * everywhere else.
 *
 *   pnpm test:smoke                                   against a local build
 *   E2E_BASE_URL=https://example.org pnpm test:smoke  against a deployment
 *
 * They use the plain Playwright test, not the journeys' one, which
 * resets a database.
 */

interface Health {
  status: string
  database: 'ok' | 'not_configured'
}

interface Version {
  name: string
  version: string
  commit: string | null
  demo: boolean
}

/**
 * Whether this checkout has a page at the route: a page file under
 * src/app whose folders, less route groups such as (marketing), spell
 * it. The smoke workflow checks out the commit it tests, so this is
 * the code the deployment was built from.
 */
function hasPage(route: string): boolean {
  const app = join(test.info().config.rootDir, 'src', 'app')
  return readdirSync(app, { recursive: true, encoding: 'utf8' }).some(
    (file) => {
      const parts = file.split(sep)
      if (!/^page\.(tsx|ts|jsx|js|mdx)$/.test(parts.at(-1) ?? '')) return false
      const segments = parts
        .slice(0, -1)
        .filter((part) => !/^\(.*\)$/.test(part))
      return `/${segments.join('/')}` === route
    }
  )
}

async function read<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(path)
  expect(response.status(), `${path} answers`).toBe(200)
  return (await response.json()) as T
}

test.describe('smoke', { tag: SMOKE_TAG }, () => {
  test('the landing page answers with its heading', async ({ page }) => {
    // Not a visit to count: the page's analytics are not loaded
    await page.route('**/_vercel/**', (route) => route.abort())
    const response = await page.goto('/')
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })

  test('the health check answers', async ({ request }) => {
    const health = await read<Health>(request, '/api/health')
    expect(health.status).toBe('ok')
    // The demo cannot run without its database: demo mode refuses to
    // start without one. Any other deployment may have none yet.
    const { demo } = await read<Version>(request, '/api/version')
    if (demo) expect(health.database).toBe('ok')
  })

  test('the version names the release', async ({ request }) => {
    const version = await read<Version>(request, '/api/version')
    expect(version.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(version.name).not.toBe('')
    expect(typeof version.demo).toBe('boolean')
  })

  test('the sign-in page answers', async ({ page, request }) => {
    const { database } = await read<Health>(request, '/api/health')
    const response = await page.goto('/sign-in')
    expect(response?.status()).toBe(200)
    if (database === 'ok') {
      await expect(page.getByRole('textbox', { name: 'Email' })).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: 'Password' })
      ).toBeVisible()
    } else {
      // Sign-in needs a database, and the page says so
      await expect(
        page.getByText('This area is not set up on this deployment')
      ).toBeVisible()
    }
  })

  test('robots.txt keeps crawlers out of the app', async ({ request }) => {
    const response = await request.get('/robots.txt')
    expect(response.status()).toBe(200)
    const robots = await response.text()
    expect(robots).toContain('Disallow: /app/')
    expect(robots).toContain('Disallow: /ops/')
    expect(robots).toMatch(/^Sitemap: https?:\/\//m)
  })

  test('the demo page answers on the demo', async ({ page, request }) => {
    const { demo } = await read<Version>(request, '/api/version')
    test.skip(!demo, 'This deployment is not the demo')
    // Until the page exists in the code. From then on, a demo that
    // answers 404 fails here.
    test.skip(!hasPage('/demo'), 'This checkout has no /demo page yet')

    const response = await page.goto('/demo')
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })
})
