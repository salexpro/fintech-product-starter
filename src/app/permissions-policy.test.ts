import { describe, expect, it } from 'vitest'

import nextConfig from '../../next.config'

/** The Permissions-Policy every path gets, from next.config.ts. */
async function permissionsPolicy() {
  const routes = (await nextConfig.headers!()) ?? []
  const all = routes.find((route) => route.source === '/:path*')
  return all?.headers.find((header) => header.key === 'Permissions-Policy')
    ?.value
}

describe('the Permissions-Policy header', () => {
  it('turns off the features the app never uses', async () => {
    expect(await permissionsPolicy()).toBe(
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    )
  })

  it('names no feature the browser does not know, which it logs on every page', async () => {
    expect(await permissionsPolicy()).not.toContain('browsing-topics')
  })
})
