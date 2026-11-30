import { MutationObserver, onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApiClient } from './client'
import { errorMessage } from './errors'
import { IDEMPOTENCY_KEY_HEADER } from './idempotency'
import { isOfflineError, OFFLINE_MESSAGE, OfflineError } from './offline'
import { createQueryClient, writePolicy } from './query-policy'

// The test runs in Node, where navigator is the runtime's own
let onLine = true
beforeEach(() => {
  onLine = true
  vi.stubGlobal('navigator', {
    get onLine() {
      return onLine
    },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

function client() {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  )
  return {
    fetch,
    api: createApiClient({ baseUrl: 'https://app.example.org', fetch }),
  }
}

describe('a write while offline', () => {
  it('is not sent, and says so in plain words', async () => {
    onLine = false
    const { api, fetch } = client()
    const error = await api
      .POST('/api/v1/me/sessions/revoke-others', {
        params: { header: { [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() } },
      })
      .catch((thrown: unknown) => thrown)

    expect(fetch).not.toHaveBeenCalled()
    expect(isOfflineError(error)).toBe(true)
    expect(errorMessage(error)).toBe('You are offline. Nothing was sent.')
    expect(OFFLINE_MESSAGE).toBe('You are offline. Nothing was sent.')
  })

  it('goes out as usual while online', async () => {
    const { api, fetch } = client()
    await api.POST('/api/v1/me/sessions/revoke-others', {
      params: { header: { [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() } },
    })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('leaves a read to the query cache, which waits for the connection', async () => {
    onLine = false
    const { api, fetch } = client()
    await api.GET('/api/v1/me')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('fails at once instead of waiting in a queue to be sent later', async () => {
    onlineManager.setOnline(false)
    onLine = false
    const sent = vi.fn(async () => {
      throw new OfflineError()
    })
    const result = new MutationObserver(createQueryClient(), {
      ...writePolicy('revokeOtherSessions'),
      mutationFn: sent,
    })
      .mutate()
      .catch((thrown: unknown) => thrown)

    // A paused write would sit here until the connection came back, and
    // then go out with nobody looking
    expect(await result).toBeInstanceOf(OfflineError)
    expect(sent).toHaveBeenCalledOnce()
  })
})
