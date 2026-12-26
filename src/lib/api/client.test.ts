import { describe, expect, it, vi } from 'vitest'

import { isIdempotencyKey } from '~domain/idempotency/key'

import { createApiClient, isIdempotentRoute } from './client'
import { ApiError } from './errors'
import { IDEMPOTENCY_KEY_HEADER } from './idempotency'
import { operations } from './operations.gen'
import { PROBLEM_CONTENT_TYPE } from './problem'

const json = (status: number, body: unknown, type = 'application/json') =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': type },
  })

/** A client whose requests go to `handler` instead of the network. */
function clientWith(
  handler: (request: Request) => Response | Promise<Response>,
  refresh: () => Promise<boolean> = async () => false
) {
  const seen: Request[] = []
  const fetch = vi.fn(async (request: Request) => {
    seen.push(request.clone())
    return handler(request)
  })
  return {
    client: createApiClient({
      baseUrl: 'https://app.example.org',
      fetch,
      refresh,
    }),
    seen,
    fetch,
  }
}

const me = {
  user: {
    id: 'u_1',
    name: 'Jordan Lee',
    email: 'j@example.org',
    twoFactorEnabled: true,
  },
  roles: ['customer'],
  permissions: [],
  credentialKind: 'session',
  sessionExpiresAt: '2026-01-01T00:00:00.000Z',
  stepUpEnforced: true,
}

describe('the API client', () => {
  it('returns typed data for a successful call', async () => {
    const { client, seen } = clientWith(() => json(200, me))
    const { data } = await client.GET('/api/v1/me')
    expect(data?.user.name).toBe('Jordan Lee')
    expect(seen[0].url).toBe('https://app.example.org/api/v1/me')
    expect(seen[0].headers.get('accept')).toBe('application/json')
    expect(seen[0].credentials).toBe('same-origin')
  })

  it('throws an ApiError with the code and field errors of a problem', async () => {
    const { client } = clientWith(() =>
      json(
        422,
        {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
          code: 'VALIDATION_FAILED',
          detail: 'The request is not valid.',
          errors: [{ path: 'roles.0', message: 'Unknown role' }],
        },
        PROBLEM_CONTENT_TYPE
      )
    )

    const error = await client
      .POST('/api/ops/v1/users/{userId}/roles', {
        params: {
          path: { userId: 'u_2' },
          header: { [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() },
        },
        body: { roles: ['auditor'] },
      })
      .catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
      fieldErrors: { 'roles.0': 'Unknown role' },
    })
  })

  it('fills in the path and sends the body as JSON', async () => {
    const { client, seen } = clientWith(() =>
      json(200, { userId: 'u_2', roles: ['auditor'] })
    )
    const key = crypto.randomUUID()
    await client.POST('/api/ops/v1/users/{userId}/roles', {
      params: {
        path: { userId: 'u_2' },
        header: { [IDEMPOTENCY_KEY_HEADER]: key },
      },
      body: { roles: ['auditor'] },
    })
    expect(seen[0].url).toBe(
      'https://app.example.org/api/ops/v1/users/u_2/roles'
    )
    expect(seen[0].headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(key)
    expect(await seen[0].json()).toEqual({ roles: ['auditor'] })
  })

  it('retries once after a 401 when the session can be refreshed', async () => {
    let calls = 0
    const refresh = vi.fn(async () => true)
    const { client } = clientWith(() => {
      calls += 1
      return calls === 1
        ? json(
            401,
            { status: 401, code: 'UNAUTHENTICATED' },
            PROBLEM_CONTENT_TYPE
          )
        : json(200, me)
    }, refresh)

    const { data } = await client.GET('/api/v1/me')
    expect(data?.user.id).toBe('u_1')
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('throws UNAUTHENTICATED when the session is gone', async () => {
    const { client, fetch } = clientWith(() =>
      json(401, { status: 401, code: 'UNAUTHENTICATED' }, PROBLEM_CONTENT_TYPE)
    )
    await expect(client.GET('/api/v1/me')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    })
    expect(fetch).toHaveBeenCalledOnce()
  })
})

describe('a request the server wants a code for', () => {
  const problem = (status: number, code: string, scope?: string) =>
    json(status, { status, code, scope }, PROBLEM_CONTENT_TYPE)
  const wantsCode = (scope: string) => problem(403, 'STEP_UP_REQUIRED', scope)
  const header = () => ({ [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() })
  const failure = async (sent: Promise<unknown>) => {
    const error = await sent.catch((thrown: unknown) => thrown)
    if (!(error instanceof ApiError)) throw new Error('Expected an ApiError')
    return error
  }
  const withdrawal = {
    amount: '5.00',
    destinationId: '0198c1a0-0000-7000-8000-000000000001',
  }

  it('comes back with the error as it was sent, to ask the code for', async () => {
    const { client, seen } = clientWith(() => wantsCode('withdrawal:create'))
    const error = await failure(
      client.POST('/api/v1/withdrawals', {
        params: { header: header() },
        body: withdrawal,
      })
    )
    expect(error.refusedRequest).toEqual({ body: withdrawal })
    // The copy is of what went out, not of what the caller holds
    expect(error.refusedRequest?.body).toEqual(await seen[0].json())
  })

  it('names what the path names', async () => {
    const { client } = clientWith(() => wantsCode('ops:role:assign'))
    const error = await failure(
      client.POST('/api/ops/v1/users/{userId}/roles', {
        params: { path: { userId: 'u_2' }, header: header() },
        body: { roles: ['auditor'] },
      })
    )
    expect(error.refusedRequest).toEqual({
      params: { userId: 'u_2' },
      body: { roles: ['auditor'] },
    })
  })

  it('is there after a session refresh as well', async () => {
    let calls = 0
    const { client } = clientWith(
      () => {
        calls += 1
        return calls === 1
          ? problem(401, 'UNAUTHENTICATED')
          : wantsCode('withdrawal:create')
      },
      async () => true
    )
    const error = await failure(
      client.POST('/api/v1/withdrawals', {
        params: { header: header() },
        body: withdrawal,
      })
    )
    expect(calls).toBe(2)
    expect(error.refusedRequest).toEqual({ body: withdrawal })
  })

  it('is left out where a code covers more than one request', async () => {
    const { client } = clientWith(() => wantsCode('security:change'))
    const error = await failure(
      client.POST('/api/v1/me/sessions/revoke-others', {
        params: { header: header() },
      })
    )
    expect(error.code).toBe('STEP_UP_REQUIRED')
    expect(error.refusedRequest).toBeUndefined()
  })

  it('is left out of every other failure', async () => {
    const { client } = clientWith(() => problem(409, 'INSUFFICIENT_FUNDS'))
    const error = await failure(
      client.POST('/api/v1/withdrawals', {
        params: { header: header() },
        body: withdrawal,
      })
    )
    expect(error.refusedRequest).toBeUndefined()
  })
})

describe('idempotency keys in the client', () => {
  it('knows which routes take one, from the generated list', () => {
    for (const operation of Object.values(operations)) {
      expect(isIdempotentRoute(operation.method, operation.path)).toBe(
        operation.idempotent
      )
    }
    expect(isIdempotentRoute('post', '/api/v1/me/sessions/revoke-others')).toBe(
      true
    )
    expect(isIdempotentRoute('GET', '/api/v1/me/sessions/revoke-others')).toBe(
      false
    )
  })

  it('adds a key to an idempotent call that came without one', async () => {
    const { client, seen } = clientWith(() => json(200, { revoked: 0 }))
    // Past the types on purpose: they ask for the header
    await client.POST('/api/v1/me/sessions/revoke-others', {} as never)
    expect(isIdempotencyKey(seen[0].headers.get(IDEMPOTENCY_KEY_HEADER))).toBe(
      true
    )
  })

  it('keeps the key the caller chose', async () => {
    const { client, seen } = clientWith(() => json(200, { revoked: 0 }))
    const key = crypto.randomUUID()
    await client.POST('/api/v1/me/sessions/revoke-others', {
      params: { header: { [IDEMPOTENCY_KEY_HEADER]: key } },
    })
    expect(seen[0].headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(key)
  })

  it('adds no key to a call that takes none', async () => {
    const { client, seen } = clientWith(() => json(200, me))
    await client.GET('/api/v1/me')
    expect(seen[0].headers.has(IDEMPOTENCY_KEY_HEADER)).toBe(false)
  })
})
