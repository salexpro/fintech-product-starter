import { describe, expect, it } from 'vitest'

import robots, { PRIVATE_PATHS } from './robots'
import sitemap from './sitemap'

describe('robots and the sitemap', () => {
  it('keeps the product, the ops console, the API and sign-in out', () => {
    for (const path of ['/app', '/ops', '/api', '/sign-in', '/demo']) {
      expect(PRIVATE_PATHS).toContain(path)
    }
    const { rules } = robots()
    expect(rules).toMatchObject({ userAgent: '*', disallow: PRIVATE_PATHS })
  })

  it('lists only public pages in the sitemap', () => {
    for (const entry of sitemap()) {
      const { pathname } = new URL(entry.url)
      expect(
        PRIVATE_PATHS.some(
          (path) => pathname === path || pathname.startsWith(`${path}/`)
        ),
        pathname
      ).toBe(false)
    }
  })
})
