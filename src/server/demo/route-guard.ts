import 'server-only'

import { API_ERROR_CODES } from '~lib/api/problem'
import { siteConfig } from '~lib/site'
import type { RouteContract } from '~server/http/contract'
import {
  ROUTE_CONTRACT,
  type DefinedRoute,
  type RouteContext,
} from '~server/http/define-route'
import { problemResponse } from '~server/http/problem'

import { demoMode } from './mode'

/**
 * Wraps a route of the demo, so that it exists in demo mode only.
 *
 * Outside demo mode the route answers 404 before anything else: no
 * session is read, no rate limit is counted, the body is not looked at
 * and the database is not touched. The route is simply not there.
 *
 * In demo mode a write is refused when a browser sent it from another
 * site, as defineRoute does for a write with a session. The demo's
 * writes have no session to check yet, and two of them set one, so a
 * page elsewhere must not be able to sign a visitor in behind their
 * back.
 *
 * The contract stays on the wrapped route, so the route tests, the
 * OpenAPI document and the typed client see it like any other.
 */
export function demoOnly<Contract extends RouteContract>(
  route: DefinedRoute<Contract>
): DefinedRoute<Contract> {
  const contract = route[ROUTE_CONTRACT]
  const guarded = async (request: Request, context: RouteContext) => {
    if (!demoMode()) {
      return problemResponse({
        status: 404,
        code: API_ERROR_CODES.not_found,
        detail: 'There is nothing at this address.',
      })
    }
    if (contract.method !== 'GET' && isCrossSite(request)) {
      return problemResponse({
        status: 403,
        code: API_ERROR_CODES.cross_site_request,
        detail: 'This request came from another site.',
      })
    }
    return route(request, context)
  }
  return Object.assign(guarded, { [ROUTE_CONTRACT]: contract } as const)
}

/** The same test as defineRoute's for a write with a session. */
function isCrossSite(request: Request): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite !== null) {
    return fetchSite !== 'same-origin' && fetchSite !== 'none'
  }
  const origin = request.headers.get('origin')
  return (
    origin !== null &&
    origin !== new URL(request.url).origin &&
    origin !== new URL(siteConfig.url).origin
  )
}
