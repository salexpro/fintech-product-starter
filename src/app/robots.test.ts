import { describe, expect, it } from 'vitest'

import robots, { PRIVATE_PATHS } from './robots'
import sitemap from './sitemap'

/**
 * Whether a robots rule matches a path, as RFC 9309 reads it: the rule
 * is a prefix, * stands for any run of characters, and a $ at the end
 * means the path ends there.
 */
function matches(rule: string, path: string) {
  const anchored = rule.endsWith('$')
  const pattern = (anchored ? rule.slice(0, -1) : rule)
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(path)
}

/**
 * Whether a crawler may fetch a path: the longest rule that matches
 * decides, Allow wins a tie, and a path no rule matches is allowed.
 */
function allows(path: string) {
  const [group] = [robots().rules].flat()
  const list = (rules: string | string[] | undefined) => [rules ?? []].flat()
  let decision = { length: -1, allow: true }
  for (const [rules, allow] of [
    [list(group.allow), true],
    [list(group.disallow), false],
  ] as const) {
    for (const rule of rules) {
      if (!matches(rule, path)) continue
      const longer = rule.length > decision.length
      if (longer || (rule.length === decision.length && allow)) {
        decision = { length: rule.length, allow }
      }
    }
  }
  return decision.allow
}

describe('robots and the sitemap', () => {
  it('lists the product, the ops console, the API and sign-in as private', () => {
    for (const path of ['/app', '/ops', '/api', '/sign-in', '/demo']) {
      expect(PRIVATE_PATHS).toContain(path)
    }
    expect(robots().rules).toMatchObject({ userAgent: '*' })
  })

  it.each([
    '/',
    '/apple-icon.png',
    '/icon.svg',
    '/favicon.ico',
    // The share image, as the build names it
    '/opengraph-image-pwu6ef',
    '/opengraph-image-pwu6ef?be8eb5f57108b406',
    '/sitemap.xml',
    // Paths that only start with the same letters as a private one
    '/apply',
    '/api-docs',
    '/demos',
    '/sign-in-help',
  ])('lets crawlers fetch %s', (path) => {
    expect(allows(path)).toBe(true)
  })

  it.each([
    '/app',
    '/app/',
    '/app/x',
    '/app?tab=1',
    '/app/settings/security',
    '/ops',
    '/ops/users',
    '/demo',
    '/demo/x',
    '/api/x',
    '/api/v1/me',
    '/api/csp-report',
    '/sign-in',
    '/sign-in?next=%2Fapp',
  ])('keeps crawlers out of %s', (path) => {
    expect(allows(path)).toBe(false)
  })

  it('lists only public pages in the sitemap', () => {
    for (const entry of sitemap()) {
      const { pathname } = new URL(entry.url)
      expect(allows(pathname), pathname).toBe(true)
      expect(
        PRIVATE_PATHS.some(
          (path) => pathname === path || pathname.startsWith(`${path}/`)
        ),
        pathname
      ).toBe(false)
    }
  })
})
