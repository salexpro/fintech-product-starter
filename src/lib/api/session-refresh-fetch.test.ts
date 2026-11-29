import { describe, expect, it, vi } from 'vitest'

import { createSessionRefreshFetch } from './session-refresh-fetch'

const ORIGIN = 'https://app.example.org'

const request = (path = '/api/v1/me', init: RequestInit = {}) =>
  new Request(`${ORIGIN}${path}`, init)

const status = (code: number) => new Response(null, { status: code })

/** A fetch that answers with the given statuses, in order. */
const answering = (...codes: number[]) => {
  const seen: Request[] = []
  const send = vi.fn(async (input: Request) => {
    seen.push(input)
    return status(codes[Math.min(seen.length - 1, codes.length - 1)])
  })
  return { send, seen }
}

describe('createSessionRefreshFetch', () => {
  it('passes a response that is not a 401 through, without a refresh', async () => {
    const refresh = vi.fn(async () => true)
    for (const code of [200, 403, 404, 500]) {
      const { send } = answering(code)
      const fetch = createSessionRefreshFetch({ refresh, fetch: send })
      expect((await fetch(request())).status).toBe(code)
      expect(send).toHaveBeenCalledOnce()
    }
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes the session after a 401 and sends the request once more', async () => {
    const { send } = answering(401, 200)
    const refresh = vi.fn(async () => true)
    const fetch = createSessionRefreshFetch({ refresh, fetch: send })

    expect((await fetch(request())).status).toBe(200)
    expect(refresh).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('retries once, however many 401s there are', async () => {
    const { send } = answering(401, 401, 200)
    const refresh = vi.fn(async () => true)
    const fetch = createSessionRefreshFetch({ refresh, fetch: send })

    expect((await fetch(request())).status).toBe(401)
    expect(send).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('returns the first 401 when the session is gone', async () => {
    const { send } = answering(401)
    const fetch = createSessionRefreshFetch({
      refresh: async () => false,
      fetch: send,
    })
    expect((await fetch(request())).status).toBe(401)
    expect(send).toHaveBeenCalledOnce()
  })

  it('returns the first 401 when the refresh itself fails', async () => {
    const { send } = answering(401)
    const fetch = createSessionRefreshFetch({
      refresh: async () => {
        throw new TypeError('Failed to fetch')
      },
      fetch: send,
    })
    expect((await fetch(request())).status).toBe(401)
    expect(send).toHaveBeenCalledOnce()
  })

  it('sends the same request again: method, body and idempotency key', async () => {
    const { send, seen } = answering(401, 200)
    const fetch = createSessionRefreshFetch({
      refresh: async () => true,
      fetch: send,
    })
    const key = crypto.randomUUID()

    await fetch(
      request('/api/v1/me/sessions/revoke-others', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ note: 'same' }),
      })
    )

    expect(seen).toHaveLength(2)
    const [first, second] = seen
    expect(second.method).toBe('POST')
    expect(second.url).toBe(first.url)
    expect(second.headers.get('Idempotency-Key')).toBe(key)
    expect(await second.json()).toEqual({ note: 'same' })
  })

  it('shares one refresh between requests that fail together', async () => {
    let resolve: (alive: boolean) => void = () => {}
    const refresh = vi.fn(
      () => new Promise<boolean>((done) => (resolve = done))
    )
    const calls = new Map<string, number>()
    const send = vi.fn(async (input: Request) => {
      const count = (calls.get(input.url) ?? 0) + 1
      calls.set(input.url, count)
      return status(count === 1 ? 401 : 200)
    })
    const fetch = createSessionRefreshFetch({ refresh, fetch: send })

    const all = Promise.all([
      fetch(request('/api/v1/me')),
      fetch(request('/api/v1/step-up/methods')),
      fetch(request('/api/ops/v1/users')),
    ])
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
    resolve(true)

    expect((await all).map((response) => response.status)).toEqual([
      200, 200, 200,
    ])
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('refreshes again for a 401 that comes later', async () => {
    const refresh = vi.fn(async () => true)
    const fetch = createSessionRefreshFetch({
      refresh,
      fetch: answering(401, 200, 401, 200).send,
    })
    await fetch(request())
    await fetch(request())
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('never retries a request to the auth endpoints', async () => {
    const { send } = answering(401)
    const refresh = vi.fn(async () => true)
    const fetch = createSessionRefreshFetch({ refresh, fetch: send })

    const response = await fetch(
      request('/api/auth/sign-in/email', { method: 'POST' })
    )
    expect(response.status).toBe(401)
    expect(refresh).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledOnce()
  })
})
