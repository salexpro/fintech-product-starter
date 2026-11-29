import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

const MAX_BYTES = 16 * 1024
const url = 'http://localhost/api/csp-report'
const headers = { 'content-type': 'application/csp-report' }

/** A well-formed report, padded with `pad` until it is at least `bytes` long. */
function reportOf(bytes: number, pad = 'x') {
  const report = (note: string) =>
    JSON.stringify({
      'csp-report': {
        'document-uri': 'https://site.example/',
        'effective-directive': 'img-src',
        note,
      },
    })
  const room = bytes - Buffer.byteLength(report(''))
  return report(pad.repeat(Math.ceil(room / Buffer.byteLength(pad))))
}

const CHUNK = 1024

/**
 * A request whose body arrives in 1 KB chunks with no Content-Length,
 * the way a chunked upload does. `sent` tells how much of it was read.
 */
function streamed(text: string) {
  const bytes = new TextEncoder().encode(text)
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes.length) return controller.close()
      controller.enqueue(bytes.subarray(sent, sent + CHUNK))
      sent = Math.min(sent + CHUNK, bytes.length)
    },
  })
  const request = new Request(url, {
    method: 'POST',
    headers,
    body,
    duplex: 'half',
  } as RequestInit)
  expect(request.headers.get('content-length')).toBeNull()
  return { request, sent: () => sent }
}

describe('POST /api/csp-report', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('takes a streamed report of exactly the cap', async () => {
    const text = reportOf(MAX_BYTES)
    expect(Buffer.byteLength(text)).toBe(MAX_BYTES)
    const response = await POST(streamed(text).request)
    expect(response.status).toBe(204)
    expect(console.warn).toHaveBeenCalledOnce()
  })

  it('refuses a streamed body one byte over the cap, with no Content-Length', async () => {
    const text = reportOf(MAX_BYTES + 1)
    expect(Buffer.byteLength(text)).toBe(MAX_BYTES + 1)
    const response = await POST(streamed(text).request)
    expect(response.status).toBe(413)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('stops reading a streamed body once it passes the cap', async () => {
    const { request, sent } = streamed(reportOf(1024 * 1024))
    const response = await POST(request)
    expect(response.status).toBe(413)
    expect(sent()).toBeLessThanOrEqual(MAX_BYTES + 2 * CHUNK)
  })

  it('counts bytes, not characters', async () => {
    // The euro sign is one character and three bytes
    const text = reportOf(MAX_BYTES + 1, '€')
    expect(text.length).toBeLessThan(MAX_BYTES)
    expect(Buffer.byteLength(text)).toBeGreaterThan(MAX_BYTES)
    const response = await POST(streamed(text).request)
    expect(response.status).toBe(413)
  })

  it('refuses a body whose Content-Length is over the cap before reading it', async () => {
    const request = new Request(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': String(MAX_BYTES + 1) },
      body: '{}',
    })
    const response = await POST(request)
    expect(response.status).toBe(413)
    expect(request.bodyUsed).toBe(false)
  })
})
