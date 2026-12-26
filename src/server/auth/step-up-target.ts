import 'server-only'

import { requestDigest } from '~domain/step-up/digest'
import { coversOneRequest, type StepUpScope } from '~domain/step-up/policy'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { RouteContract } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import { ApiProblem } from '~server/http/problem'
import { readWithContract } from '~server/http/read-request'

import type { StepUpTarget } from './adapter'

/** The request a person approves, as a request for a code names it. */
export interface ApprovedRequest {
  params?: Record<string, string>
  body?: Record<string, unknown>
}

/**
 * The route a scope guards, for a scope whose grant covers one request.
 * Each has one, or a code could be asked for one route and used on another.
 */
export function routeOf(scope: StepUpScope): RouteContract {
  const routes = contracts.filter(({ stepUp }) => stepUp === scope)
  if (routes.length !== 1) {
    throw new Error(`${scope} guards ${routes.length} routes, and needs one`)
  }
  return routes[0]
}

/**
 * What a verification is for: its scope and, where the scope covers one
 * request, the digest of that request.
 *
 * The caller says which request, in full, and it is read here with the
 * contract of its own route, as the route will read it when it arrives.
 * The guard works out the digest again from what does arrive. So the
 * server decides whether the two are the same, and the browser is never
 * asked.
 *
 * @throws ApiProblem 422 when the request is left out, or is one its route
 * would not take.
 */
export function stepUpTarget(
  scope: StepUpScope,
  request: ApprovedRequest | undefined
): StepUpTarget {
  if (!coversOneRequest(scope)) return { scope, requestDigest: null }
  if (!request) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      // Also read by somebody whose page is older than this rule
      detail:
        'This code has to say what it approves. Load the page again, then try once more.',
      errors: [
        { path: 'request', message: 'Say which request the code is for.' },
      ],
    })
  }
  const route = routeOf(scope)
  const read = readWithContract(
    route,
    { params: request.params ?? {}, body: request.body },
    { params: 'request.params', body: 'request.body' }
  )
  return {
    scope,
    requestDigest: requestDigest({ operationId: route.operationId, ...read }),
  }
}
