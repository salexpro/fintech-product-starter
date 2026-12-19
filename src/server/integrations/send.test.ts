import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { isPublicAddress } from './addresses'
import { MAX_ANSWER_BYTES, sendWebhook, type SendOptions } from './send'

// The call itself is made to a server on this machine. Two things are
// swapped for that, and only here: plain HTTP in place of HTTPS, and a
// check that lets loopback through. Everything else is the real code.

let server: Server | undefined

afterEach(async () => {
  server?.closeAllConnections()
  await new Promise((done) => (server ? server.close(done) : done(undefined)))
  server = undefined
})

async function listen(
  handler: Parameters<typeof createServer>[1]
): Promise<number> {
  server = createServer(handler)
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
  return (server.address() as AddressInfo).port
}

const toThisMachine: SendOptions = {
  request: httpRequest as SendOptions['request'],
  resolve: async () => ['127.0.0.1'],
  isAllowed: (address) => address === '127.0.0.1',
}

const message = {
  headers: { 'webhook-id': 'evt_1' },
  body: '{"type":"transfer.settled"}',
}

describe('where a webhook may go', () => {
  // A request that is ever made here fails the test
  const request = vi.fn(() => {
    throw new Error('Nothing may be sent')
  }) as unknown as NonNullable<SendOptions['request']>
  const answers = (addresses: string[]) => async () => addresses

  it.each([
    ['a private address', ['10.0.0.5']],
    ['loopback', ['127.0.0.1']],
    ['the metadata service', ['169.254.169.254']],
    ['a mapped address', ['::ffff:10.0.0.5']],
    ['a unique local address', ['fd00:ec2::254']],
    ['a public address and a private one', ['93.184.216.34', '10.0.0.5']],
    ['something that is not an address', ['hooks.internal']],
  ])('refuses a name that resolves to %s', async (_, addresses) => {
    const result = await sendWebhook(
      { url: 'https://hooks.example.org/in', ...message },
      { request, resolve: answers(addresses) }
    )
    expect(result).toMatchObject({
      outcome: 'address_refused',
      statusCode: null,
    })
    expect(request).not.toHaveBeenCalled()
  })

  // Each of these is an address in disguise. The URL parser writes them
  // in the usual form, and no name is looked up.
  it.each([
    'https://127.0.0.1/',
    'https://127.1/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://0x7f.0.0.1/',
    'https://0177.0.0.1/',
    'https://017700000001/',
    'https://0/',
    'https://127.0.0.1./',
    'https://%31%32%37.0.0.1/',
    'https://１２７.0.0.1/',
    'https://127。0。0。1/',
    'https://10.0.0.1:8443/in',
    'https://169.254.169.254/latest/meta-data/',
    'https://0xa9fea9fe/latest/meta-data/',
    'https://[::1]/',
    'https://[::]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://[0:0:0:0:0:ffff:a9fe:a9fe]/',
    'https://[64:ff9b::a00:1]/',
    'https://[fd00:ec2::254]/',
    'https://[fe80::1]/',
  ])('refuses %s without a lookup', async (url) => {
    const resolve = vi.fn(answers(['93.184.216.34']))
    const result = await sendWebhook({ url, ...message }, { request, resolve })
    expect(result.outcome).toBe('address_refused')
    expect(resolve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    'http://hooks.example.org/in',
    'https://user:pass@hooks.example.org/in',
    'https://93.184.216.34@10.0.0.1/',
    'ftp://hooks.example.org/in',
    'not a url',
  ])('refuses the URL %s', async (url) => {
    const resolve = vi.fn(answers(['93.184.216.34']))
    const result = await sendWebhook({ url, ...message }, { request, resolve })
    expect(result.outcome).toBe('url_refused')
    expect(resolve).not.toHaveBeenCalled()
  })

  it('says when a name does not resolve', async () => {
    const url = 'https://hooks.example.org/in'
    const nowhere = Object.assign(new Error('nope'), { code: 'ENOTFOUND' })
    for (const resolve of [answers([]), () => Promise.reject(nowhere)]) {
      const result = await sendWebhook(
        { url, ...message },
        { request, resolve }
      )
      expect(result.outcome).toBe('name_not_found')
    }
  })

  it('checks addresses with the real rule unless it is given another', async () => {
    const result = await sendWebhook(
      { url: 'https://localhost/', ...message },
      { request }
    )
    expect(result.outcome).toBe('address_refused')
    expect(isPublicAddress('127.0.0.1')).toBe(false)
  })
})

describe('the call', () => {
  it('connects to the address that was checked, with the name in Host', async () => {
    const seen: { host?: string; id?: unknown; body?: string; url?: string } =
      {}
    const port = await listen((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        Object.assign(seen, {
          host: req.headers.host,
          id: req.headers['webhook-id'],
          url: req.url,
          body,
        })
        res.writeHead(204).end()
      })
    })
    // The name does not exist. A second lookup anywhere would fail
    const resolve = vi.fn(async () => ['127.0.0.1'])
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/in?a=1`, ...message },
      { ...toThisMachine, resolve }
    )
    expect(result).toMatchObject({ outcome: 'delivered', statusCode: 204 })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('hooks.invalid')
    expect(seen).toEqual({
      host: `hooks.invalid:${port}`,
      id: 'evt_1',
      url: '/in?a=1',
      body: message.body,
    })
  })

  it('does not follow a redirect', async () => {
    let hits = 0
    const port = await listen((_, res) => {
      hits += 1
      res.writeHead(307, { location: 'https://169.254.169.254/' }).end()
    })
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      toThisMachine
    )
    expect(result).toMatchObject({ outcome: 'redirect', statusCode: 307 })
    expect(hits).toBe(1)
  })

  it.each([400, 404, 410, 429, 500, 503])(
    'takes a %i for a failure',
    async (status) => {
      const port = await listen((_, res) => res.writeHead(status).end('no'))
      const result = await sendWebhook(
        { url: `https://hooks.invalid:${port}/`, ...message },
        toThisMachine
      )
      expect(result).toMatchObject({
        outcome: 'http_status',
        statusCode: status,
      })
    }
  )

  it.each([600, 999])(
    'takes %i, a status HTTP does not have, for a failure with no code to keep',
    async (status) => {
      const port = await listen((_, res) => res.writeHead(status).end('no'))
      const result = await sendWebhook(
        { url: `https://hooks.invalid:${port}/`, ...message },
        toThisMachine
      )
      // The column of a try takes 100 to 599. A code outside it would
      // make recording the try fail, and the webhook go out again
      expect(result).toMatchObject({ outcome: 'http_status', statusCode: null })
    }
  )

  it('gives up on a server that does not answer', async () => {
    const port = await listen(() => {})
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      { ...toThisMachine, timeoutMs: 60 }
    )
    expect(result).toMatchObject({ outcome: 'timeout', statusCode: null })
  })

  it('counts a slow lookup against the same deadline', async () => {
    const result = await sendWebhook(
      { url: 'https://hooks.invalid/', ...message },
      { ...toThisMachine, timeoutMs: 40, resolve: () => new Promise(() => {}) }
    )
    expect(result.outcome).toBe('timeout')
  })

  it('stops reading an answer without end', async () => {
    let sent = 0
    const port = await listen((_, res) => {
      res.writeHead(200)
      const chunk = Buffer.alloc(16 * 1024)
      const write = () => {
        while (!res.destroyed && res.write(chunk)) sent += chunk.length
      }
      res.on('drain', write)
      write()
    })
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      { ...toThisMachine, timeoutMs: 5_000 }
    )
    // The status had arrived, and that is what counts
    expect(result).toMatchObject({ outcome: 'delivered', statusCode: 200 })
    expect(result.durationMs).toBeLessThan(4_000)
    expect(MAX_ANSWER_BYTES).toBeLessThanOrEqual(16 * 1024)
    expect(sent).toBeGreaterThan(0)
  })

  it('does not wait past the deadline for the end of an answer', async () => {
    const port = await listen((_, res) => {
      res.writeHead(200)
      res.write('a')
    })
    const started = Date.now()
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      { ...toThisMachine, timeoutMs: 80 }
    )
    expect(result.outcome).toBe('delivered')
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('says when the connection drops', async () => {
    const port = await listen((req) => req.socket.destroy())
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      toThisMachine
    )
    expect(result).toMatchObject({ outcome: 'connection', statusCode: null })
  })

  it('speaks TLS unless a test says otherwise', async () => {
    // The server on the other side speaks plain HTTP
    const port = await listen((_, res) => res.writeHead(200).end())
    const result = await sendWebhook(
      { url: `https://hooks.invalid:${port}/`, ...message },
      { ...toThisMachine, request: undefined }
    )
    expect(result).toMatchObject({ outcome: 'tls', statusCode: null })
  })
})
