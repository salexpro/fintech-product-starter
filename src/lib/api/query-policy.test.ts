import { MutationObserver } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { ApiError } from './errors'
import {
  createIdempotencyKeys,
  IDEMPOTENCY_KEY_HEADER,
  sendWithIdempotencyKey,
} from './idempotency'
import { operations, type OperationId } from './operations.gen'
import {
  createQueryClient,
  QUERY_DEFAULTS,
  READ_POLICY,
  readPolicy,
  retryRead,
  writePolicy,
} from './query-policy'

const httpError = (status: number) => new ApiError(status, null)

describe('retryRead', () => {
  it('retries a server error and a lost connection, twice at most', () => {
    for (const error of [httpError(500), httpError(503), new TypeError()]) {
      expect(retryRead(0, error)).toBe(true)
      expect(retryRead(1, error)).toBe(true)
      expect(retryRead(2, error)).toBe(false)
    }
  })

  it('does not retry an answer that will not change', () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      expect(retryRead(0, httpError(status))).toBe(false)
    }
  })
})

describe('readPolicy', () => {
  it('names only reads that exist', () => {
    for (const id of Object.keys(READ_POLICY) as OperationId[]) {
      expect(operations[id].method).toBe('GET')
    }
  })

  it('has a default for an operation without an entry', () => {
    expect(readPolicy('getVersion')).toEqual({
      staleTime: 30_000,
      gcTime: 300_000,
    })
  })

  it('keeps the list of users close to live and the profile for a minute', () => {
    expect(readPolicy('listUsers').staleTime).toBeLessThan(
      readPolicy('getMe').staleTime
    )
    expect(readPolicy('getMe').staleTime).toBe(60_000)
  })
})

describe('writePolicy', () => {
  it('never retries a write', () => {
    expect(writePolicy('assignRoles').retry).toBe(0)
    expect(QUERY_DEFAULTS.mutations?.retry).toBe(0)
  })

  it('puts the writes of one operation in one scope', () => {
    expect(writePolicy('revokeOtherSessions')).toEqual({
      mutationKey: ['revokeOtherSessions'],
      retry: 0,
      networkMode: 'always',
      scope: { id: 'revokeOtherSessions' },
    })
  })

  it('keeps writes for different records apart', () => {
    const first = writePolicy('assignRoles', 'user_1')
    const second = writePolicy('assignRoles', 'user_2')
    expect(first.scope.id).toBe('assignRoles:user_1')
    expect(second.scope.id).not.toBe(first.scope.id)
  })

  it('runs two writes in one scope one after the other, never together', async () => {
    const client = createQueryClient()
    let inFlight = 0
    let most = 0
    const order: string[] = []
    const write = (name: string) =>
      new MutationObserver(client, {
        ...writePolicy('revokeOtherSessions'),
        mutationFn: async () => {
          inFlight += 1
          most = Math.max(most, inFlight)
          order.push(`start ${name}`)
          await new Promise((resolve) => setTimeout(resolve, 10))
          order.push(`end ${name}`)
          inFlight -= 1
          return name
        },
      }).mutate()

    // A double click
    await Promise.all([write('first'), write('second')])

    expect(most).toBe(1)
    expect(order).toEqual([
      'start first',
      'end first',
      'start second',
      'end second',
    ])
  })

  it('does not make a double click one request: the second gets a new key', async () => {
    // Why a money form needs useSubmitGuard as well as the scope
    const client = createQueryClient()
    const keys = createIdempotencyKeys<{ amount: string }>()
    const sent: string[] = []
    const write = () =>
      new MutationObserver(client, {
        ...writePolicy('createDeposit'),
        mutationFn: () =>
          sendWithIdempotencyKey(keys, { amount: '10.00' }, async (headers) => {
            sent.push(headers[IDEMPOTENCY_KEY_HEADER])
            await new Promise((resolve) => setTimeout(resolve, 5))
          }),
      }).mutate()

    await Promise.all([write(), write()])
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toBe(sent[1])
  })

  it('lets writes in different scopes run side by side', async () => {
    const client = createQueryClient()
    let inFlight = 0
    let most = 0
    const write = (userId: string) =>
      new MutationObserver(client, {
        ...writePolicy('assignRoles', userId),
        mutationFn: async () => {
          inFlight += 1
          most = Math.max(most, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 10))
          inFlight -= 1
        },
      }).mutate()

    await Promise.all([write('user_1'), write('user_2')])
    expect(most).toBe(2)
  })
})

describe('createQueryClient', () => {
  it('uses the defaults for reads and never retries a failed write', async () => {
    const client = createQueryClient()
    expect(client.getDefaultOptions().queries?.staleTime).toBe(30_000)

    let attempts = 0
    await new MutationObserver(client, {
      mutationFn: async () => {
        attempts += 1
        throw httpError(503)
      },
    })
      .mutate()
      .catch(() => {})
    expect(attempts).toBe(1)
  })
})
