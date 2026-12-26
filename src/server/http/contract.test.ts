import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  ContractError,
  defineContract,
  pathParamNames,
  problemsOf,
  type RouteContract,
} from './contract'

const base = {
  operationId: 'doThing',
  method: 'POST',
  path: '/api/v1/things',
  summary: 'Does a thing',
  tag: 'Things',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: { 200: { description: 'Done.', body: z.object({}) } },
} as const satisfies RouteContract

describe('defineContract', () => {
  it('returns a sound contract as it is', () => {
    expect(defineContract(base)).toBe(base)
  })

  it.each([
    ['an operationId that is not camelCase', { operationId: 'do-thing' }],
    ['a path outside /api', { path: '/v1/things' }],
    ['a path with a Next.js segment', { path: '/api/v1/things/[id]' }],
    ['a path parameter without a schema', { path: '/api/v1/things/{thingId}' }],
    [
      'a params schema the path does not use',
      { request: { params: z.object({ thingId: z.string() }) } },
    ],
    ['a GET with a body', { method: 'GET', request: { body: z.object({}) } }],
    ['a GET that takes a key', { method: 'GET', idempotent: true }],
    [
      'a public route with a permission',
      { auth: 'public', permission: 'ops:users:read' },
    ],
    [
      'a public route with step-up',
      { auth: 'public', stepUp: 'security:change' },
    ],
    ['a public route with a key', { auth: 'public', idempotent: true }],
    [
      'a cron route with a permission',
      { auth: 'cron', permission: 'ops:users:read' },
    ],
    ['a cron route with step-up', { auth: 'cron', stepUp: 'security:change' }],
    ['a cron route with a key', { auth: 'cron', idempotent: true }],
    ['a resource on a route without a key', { resource: 'thing' }],
    [
      'a resource name that is not snake_case',
      { idempotent: true, resource: 'Thing-1' },
    ],
    [
      'a transaction left to the handler on a route with a key',
      { transaction: 'own', idempotent: true },
    ],
    [
      'a transaction left to the handler on a route with step-up',
      { transaction: 'own', stepUp: 'security:change' },
    ],
    ['no responses', { responses: {} }],
    [
      'an error status among the responses',
      { responses: { 404: { description: 'Gone.', body: z.object({}) } } },
    ],
  ])('refuses %s', (_, patch) => {
    expect(() =>
      defineContract({ ...base, ...patch } as RouteContract)
    ).toThrow(ContractError)
  })

  it('accepts path parameters that match the schema', () => {
    expect(() =>
      defineContract({
        ...base,
        path: '/api/v1/things/{thingId}/parts/{partId}',
        request: {
          params: z.object({ partId: z.string(), thingId: z.string() }),
        },
      })
    ).not.toThrow()
  })
})

describe('pathParamNames', () => {
  it('lists the names in braces', () => {
    expect(pathParamNames('/api/v1/things/{thingId}/parts/{partId}')).toEqual([
      'thingId',
      'partId',
    ])
    expect(pathParamNames('/api/health')).toEqual([])
  })
})

describe('problemsOf', () => {
  const codes = (contract: RouteContract) =>
    problemsOf(contract).map((problem) => `${problem.status} ${problem.code}`)

  it('gives a public read only the server error', () => {
    expect(
      codes({ ...base, method: 'GET', auth: 'public' } as RouteContract)
    ).toEqual(['500 INTERNAL_ERROR'])
  })

  it('adds what a session implies', () => {
    expect(codes({ ...base, method: 'GET' } as RouteContract)).toEqual([
      '401 UNAUTHENTICATED',
      '500 INTERNAL_ERROR',
      '503 DATABASE_NOT_CONFIGURED',
      '503 SERVICE_UNAVAILABLE',
      '503 AUTH_NOT_CONFIGURED',
    ])
  })

  it('gives a cron route the answers of its secret, and none of a session', () => {
    const cron = {
      ...base,
      auth: 'cron',
      rateLimit: { limit: 1, windowSeconds: 1 },
    } as RouteContract
    expect(codes(cron)).toEqual([
      '401 UNAUTHENTICATED',
      '429 RATE_LIMITED',
      '500 INTERNAL_ERROR',
      '503 CRON_NOT_CONFIGURED',
      '503 DATABASE_NOT_CONFIGURED',
      '503 SERVICE_UNAVAILABLE',
    ])
    // A scheduler has no cookie to protect and no provider to ask
    expect(codes(cron)).not.toContain('403 CROSS_SITE_REQUEST')
    expect(codes(cron)).not.toContain('503 AUTH_NOT_CONFIGURED')
    expect(
      problemsOf(cron).find((problem) => problem.status === 401)?.description
    ).toMatch(/bearer token/)
  })

  it('adds what each setting implies', () => {
    const all = codes({
      ...base,
      permission: 'ops:roles:assign',
      stepUp: 'ops:role:assign',
      idempotent: true,
      resource: 'thing',
      rateLimit: { limit: 1, windowSeconds: 1 },
      request: { body: z.object({}) },
      problems: [{ status: 404, code: 'NOT_FOUND', description: 'Gone.' }],
    } as RouteContract)
    for (const expected of [
      '400 INVALID_JSON',
      '400 IDEMPOTENCY_KEY_REQUIRED',
      '400 IDEMPOTENCY_KEY_INVALID',
      '400 STEP_UP_NOT_SUPPORTED',
      '403 CROSS_SITE_REQUEST',
      '403 FORBIDDEN',
      '403 STEP_UP_REQUIRED',
      '404 NOT_FOUND',
      '409 IDEMPOTENCY_CONFLICT',
      '409 IDEMPOTENCY_IN_PROGRESS',
      '409 IDEMPOTENCY_RESOURCE_CLOSED',
      '413 PAYLOAD_TOO_LARGE',
      '415 UNSUPPORTED_MEDIA_TYPE',
      '422 VALIDATION_FAILED',
      '429 RATE_LIMITED',
      '503 STEP_UP_UNAVAILABLE',
    ]) {
      expect(all).toContain(expected)
    }
    expect(new Set(all).size).toBe(all.length)
  })

  it('lists the closed-resource answer only for a route that names a resource', () => {
    const closed = '409 IDEMPOTENCY_RESOURCE_CLOSED'
    const idempotent = { ...base, idempotent: true } as RouteContract

    expect(codes(idempotent)).not.toContain(closed)
    expect(codes({ ...idempotent, resource: 'thing' })).toContain(closed)
  })
})
