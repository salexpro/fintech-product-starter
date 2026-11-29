import { afterEach, describe, expect, it, vi } from 'vitest'

import { GET } from './route'

describe('GET /api/og', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('draws a PNG even when the font cannot be fetched', async () => {
    // No network in tests: the route falls back to the built-in font
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline')))
    )
    const response = await GET(
      new Request(`http://localhost/api/og?title=${'x'.repeat(300)}`)
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]) // "PNG"
  })
})
