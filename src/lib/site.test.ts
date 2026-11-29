import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { siteConfig } from './site'

describe('siteConfig', () => {
  it('carries the version of package.json', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
    ) as { version: string }
    expect(siteConfig.version).toBe(manifest.version)
    expect(siteConfig.version).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
