import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCustomRoute } from 'next/dist/lib/build-custom-route'
import { resolveRobots } from 'next/dist/build/webpack/loaders/metadata/resolve-route-data'
import { describe, expect, it } from 'vitest'

import nextConfig from '../../next.config'
import robots, { PRIVATE_PATHS } from './robots'
import sitemap, { marketingPaths } from './sitemap'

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

/**
 * Whether a crawler that takes the first rule that matches, in the
 * order of the file, may fetch a path. Some do, and the file has to
 * work for them too.
 */
function firstMatchAllows(path: string) {
  for (const line of resolveRobots(robots()).split('\n')) {
    const [field, rule] = line.split(': ')
    if (field !== 'Allow' && field !== 'Disallow') continue
    if (matches(rule, path)) return field === 'Allow'
  }
  return true
}

/** The X-Robots-Tag Next.js sends for a path, from next.config.ts. */
async function robotsHeaderFor(path: string) {
  let value: string | undefined
  for (const route of (await nextConfig.headers!()) ?? []) {
    const { regex } = buildCustomRoute('header', route)
    if (!new RegExp(regex).test(path)) continue
    const header = route.headers.find(
      (entry) => entry.key.toLowerCase() === 'x-robots-tag'
    )
    if (header) value = header.value
  }
  return value
}

const PUBLIC_PATHS = [
  '/',
  '/apple-icon.png',
  '/icon.svg',
  '/favicon.ico',
  // The share image, as the build names it
  '/opengraph-image-pwu6ef.png',
  '/opengraph-image-pwu6ef.png?opengraph-image.14w84k3-6ok0g.png',
  // The film of the landing page and its still
  '/film/held-withdrawal-light.mp4',
  '/film/held-withdrawal-light.jpg',
  '/sitemap.xml',
  '/robots.txt',
  // Paths that only start with the same letters as a private one
  '/apply',
  '/api-docs',
  '/demos',
  '/sign-in-help',
]

const KEPT_OUT = [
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
]

describe('robots.txt', () => {
  it('names the landing page as allowed, then each private area, as Next.js writes it', () => {
    const text = resolveRobots(robots())
    expect(text).toMatch(/^User-Agent: \*\nAllow: \/\$\n/)
    for (const path of PRIVATE_PATHS) {
      expect(text).toContain(`Disallow: ${path}$\n`)
      expect(text).toContain(`Disallow: ${path}/\n`)
    }
    expect(text).toContain('Sitemap: ')
  })

  it.each(PUBLIC_PATHS)(
    'works the same for a crawler that takes the first rule: %s is allowed',
    (path) => {
      expect(firstMatchAllows(path)).toBe(true)
    }
  )

  it.each(KEPT_OUT)(
    'works the same for a crawler that takes the first rule: %s is kept out',
    (path) => {
      expect(firstMatchAllows(path)).toBe(false)
    }
  )
})

describe('the noindex header', () => {
  it.each(KEPT_OUT.map((path) => path.split('?')[0]))(
    'is sent for %s',
    async (path) => {
      expect(await robotsHeaderFor(path)).toBe('noindex, nofollow')
    }
  )

  it.each(PUBLIC_PATHS.map((path) => path.split('?')[0]))(
    'is not sent for %s',
    async (path) => {
      expect(await robotsHeaderFor(path)).toBeUndefined()
    }
  )

  it('covers every private path robots.txt names', async () => {
    for (const path of PRIVATE_PATHS) {
      expect(await robotsHeaderFor(path), path).toBe('noindex, nofollow')
    }
  })
})

describe('the sitemap', () => {
  const appDir = fileURLToPath(new URL('.', import.meta.url))

  /** The address of every page file under a folder of src/app. */
  function pagesUnder(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return pagesUnder(path)
      if (!/^page\.tsx?$/.test(entry.name)) return []
      const segments = relative(appDir, dir)
        .split(sep)
        // A (group) folder is not part of the address
        .filter((segment) => segment !== '' && !/^\(.*\)$/.test(segment))
      return [`/${segments.join('/')}`]
    })
  }

  it('lists the marketing pages, every one of them, and nothing else', () => {
    const marketing = pagesUnder(join(appDir, '(marketing)')).sort()
    expect(marketing).toContain('/')
    expect([...marketingPaths].sort()).toEqual(marketing)
    expect(sitemap().map((entry) => new URL(entry.url).pathname)).toEqual(
      marketingPaths
    )
  })
})

describe('robots and the sitemap', () => {
  it('lists the product, the ops console, the API and sign-in as private', () => {
    for (const path of ['/app', '/ops', '/api', '/sign-in', '/demo']) {
      expect(PRIVATE_PATHS).toContain(path)
    }
    expect(robots().rules).toMatchObject({ userAgent: '*' })
  })

  it.each(PUBLIC_PATHS)('lets crawlers fetch %s', (path) => {
    expect(allows(path)).toBe(true)
  })

  it.each(KEPT_OUT)('keeps crawlers out of %s', (path) => {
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
