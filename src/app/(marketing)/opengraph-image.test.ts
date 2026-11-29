import { afterEach, describe, expect, it, vi } from 'vitest'

import Image, { size } from './opengraph-image'

const offline = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('offline')))
  )

describe('the share image', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('draws a PNG of the advertised size, with the built-in font when offline', async () => {
    offline()
    const response = await Image()
    expect(response.headers.get('content-type')).toBe('image/png')
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]) // "PNG"
    // The PNG header stores the width and height at bytes 16 and 20
    const header = new DataView(bytes.buffer)
    expect(header.getUint32(16)).toBe(size.width)
    expect(header.getUint32(20)).toBe(size.height)
  })

  it('fails a production build when the fonts cannot be fetched', async () => {
    offline()
    vi.stubEnv('NODE_ENV', 'production')
    await expect(Image()).rejects.toThrow('offline')
  })
})
