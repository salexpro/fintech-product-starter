import { describe, expect, it } from 'vitest'

import { requestDigest } from '~domain/step-up/digest'
import { coversOneRequest, STEP_UP_SCOPES } from '~domain/step-up/policy'
import { ApiProblem } from '~server/http/problem'
import { anyRequest } from '~test/setup/test-step-up'

import { routeOf, stepUpTarget, type ApprovedRequest } from './step-up-target'

const FOR_ONE_REQUEST = STEP_UP_SCOPES.filter(coversOneRequest)
const DESTINATION = '0198c1a0-0000-7000-8000-000000000001'
const HOLD = '0198c1a0-0000-7000-8000-000000000002'

const withdrawal = (amount: string, more: object = {}): ApprovedRequest => ({
  body: { amount, destinationId: DESTINATION, ...more },
})
const release = (more: object = {}): ApprovedRequest => ({
  params: { holdId: HOLD },
  body: { expectedVersion: 3, note: 'FALSE_MATCH', ...more },
})

function refusal(run: () => unknown): ApiProblem {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiProblem) return error
    throw error
  }
  throw new Error('Nothing was refused')
}

describe('routeOf', () => {
  it.each(FOR_ONE_REQUEST)(
    'knows the one route %s guards, and it takes no query',
    (scope) => {
      const route = routeOf(scope)
      expect(route.stepUp).toBe(scope)
      // A request for a code has no place for one, so the code would say
      // less than the request does
      expect(route.request.query).toBeUndefined()
    }
  )

  it('refuses to choose where a scope guards more than one', () => {
    expect(() => routeOf('webhook:manage')).toThrow(/guards 2 routes/)
  })
})

describe('stepUpTarget', () => {
  it('takes a request for every scope whose code covers one', () => {
    for (const scope of FOR_ONE_REQUEST) {
      expect(
        stepUpTarget(scope, anyRequest(scope)).requestDigest,
        scope
      ).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('is the digest of what the route will read when the request comes', () => {
    expect(stepUpTarget('withdrawal:create', withdrawal('5.00'))).toEqual({
      scope: 'withdrawal:create',
      requestDigest: requestDigest({
        operationId: 'createWithdrawal',
        body: { amount: '5.00', destinationId: DESTINATION },
      }),
    })
    expect(stepUpTarget('ops:hold:release', release())).toEqual({
      scope: 'ops:hold:release',
      requestDigest: requestDigest({
        operationId: 'releaseHold',
        params: { holdId: HOLD },
        body: { expectedVersion: 3, note: 'FALSE_MATCH' },
      }),
    })
  })

  it('leaves out what the route would drop', () => {
    expect(stepUpTarget('ops:hold:release', release({ extra: 1 }))).toEqual(
      stepUpTarget('ops:hold:release', release())
    )
  })

  it.each<[string, ApprovedRequest | undefined, string[]]>([
    ['no request', undefined, ['request']],
    [
      'a request without what the path names',
      { body: { expectedVersion: 1, note: 'FALSE_MATCH' } },
      ['request.params.holdId'],
    ],
    [
      'a request without its body',
      { params: { holdId: HOLD } },
      ['request.body'],
    ],
    [
      'a request the route would not take',
      {
        params: { holdId: 'hold_1' },
        body: { expectedVersion: 'x', note: 'FALSE_MATCH' },
      },
      ['request.params.holdId', 'request.body.expectedVersion'],
    ],
  ])('refuses %s, and names the field', (_, request, paths) => {
    const problem = refusal(() => stepUpTarget('ops:hold:release', request))
    expect(problem).toMatchObject({ status: 422, code: 'VALIDATION_FAILED' })
    expect(problem.errors?.map(({ path }) => path)).toEqual(paths)
  })

  it('names no request where a code covers more than one, whatever was sent', () => {
    for (const scope of STEP_UP_SCOPES) {
      if (coversOneRequest(scope)) continue
      const target = { scope, requestDigest: null }
      expect(stepUpTarget(scope, undefined)).toEqual(target)
      expect(stepUpTarget(scope, withdrawal('5.00'))).toEqual(target)
    }
  })
})
