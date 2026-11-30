import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { PROBLEM_CODES } from '~lib/api/problem'

import { defineContract, problemsOf } from './contract'
import {
  expectedVersionSchema,
  staleRecordProblem,
  versionSchema,
} from './contracts/shared'
import { assertFresh, STALE_RECORD_DETAIL } from './fresh'
import { ApiProblem } from './problem'

describe('assertFresh', () => {
  it('passes when the row is the one the caller looked at', () => {
    expect(() => assertFresh(1, 1)).not.toThrow()
    expect(() => assertFresh(42, 42)).not.toThrow()
  })

  it.each([
    [2, 1],
    [1, 2],
    [10, 9],
  ])(
    'answers 409 STALE_RECORD when the row is at %i and the caller saw %i',
    (actual, expected) => {
      let thrown: unknown
      try {
        assertFresh(actual, expected)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(ApiProblem)
      expect(thrown).toMatchObject({
        status: 409,
        code: 'STALE_RECORD',
        detail: 'This changed since you loaded it. Reload and try again.',
      })
    }
  )

  it('says it in words a person can act on', () => {
    expect(STALE_RECORD_DETAIL).toMatch(/^This changed since you loaded it\./)
    expect(STALE_RECORD_DETAIL).not.toMatch(/version|409|stale/i)
  })
})

describe('the shared schemas', () => {
  it.each([1, 2, 1_000_000])('take %i as a version', (value) => {
    expect(expectedVersionSchema.parse(value)).toBe(value)
    expect(versionSchema.parse(value)).toBe(value)
  })

  it.each([0, -1, 1.5, '1', null, undefined, Number.NaN])(
    'refuse %j as an expected version',
    (value) => {
      expect(expectedVersionSchema.safeParse(value).success).toBe(false)
    }
  )
})

describe('staleRecordProblem', () => {
  it('is a 409 with a code the client knows', () => {
    expect(staleRecordProblem).toMatchObject({
      status: 409,
      code: 'STALE_RECORD',
    })
    expect(PROBLEM_CODES).toContain('STALE_RECORD')
  })

  it('shows among the problems of a contract that lists it', () => {
    const contract = defineContract({
      operationId: 'releaseThing',
      method: 'POST',
      path: '/api/ops/v1/things/{thingId}/release',
      summary: 'Release a thing',
      tag: 'Things',
      auth: 'session',
      permission: 'ops:users:read',
      stepUp: null,
      idempotent: true,
      resource: null,
      rateLimit: { limit: 30, windowSeconds: 60 },
      request: {
        params: z.object({ thingId: z.string() }),
        body: z.object({ expectedVersion: expectedVersionSchema }),
      },
      responses: {
        200: {
          description: 'Released.',
          body: z.object({ version: versionSchema }),
        },
      },
      problems: [staleRecordProblem],
    })
    const codes = problemsOf(contract).map(
      (problem) => `${problem.status} ${problem.code}`
    )
    expect(codes).toContain('409 STALE_RECORD')
    // Next to the 409s of the idempotency key, which mean something else
    expect(codes).toContain('409 IDEMPOTENCY_CONFLICT')
  })
})
