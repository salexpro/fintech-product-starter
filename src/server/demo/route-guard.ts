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

import { giveJourney, journeyCookie } from './journeys'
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
      return problemResponse(
        {
          status: 404,
          code: API_ERROR_CODES.not_found,
          detail: 'There is nothing at this address.',
        },
        { requestId: callerRequestId(request) }
      )
    }
    if (contract.method !== 'GET' && isCrossSite(request)) {
      // The demo makes its own request ids, as defineRoute does there
      return problemResponse(
        {
          status: 403,
          code: API_ERROR_CODES.cross_site_request,
          detail: 'This request came from another site.',
        },
        { requestId: crypto.randomUUID() }
      )
    }
    return route(request, context)
  }
  return Object.assign(guarded, { [ROUTE_CONTRACT]: contract } as const)
}

/**
 * For the demo page's routes that sign a browser in or start a new
 * customer: once the route has answered with a success, the browser
 * gets a journey of its own (src/server/demo/journeys.ts). A browser that
 * holds one keeps it, so switching person stays in the same tour. A
 * refusal sets nothing. Asked in demo mode only, inside demoOnly.
 */
export function givesJourney<Contract extends RouteContract>(
  route: DefinedRoute<Contract>
): DefinedRoute<Contract> {
  const contract = route[ROUTE_CONTRACT]
  const given = async (request: Request, context: RouteContext) => {
    if (!demoMode()) return route(request, context)
    // Before the route runs, so that it can record what it makes under it
    const id = giveJourney(request)
    const response = await route(request, context)
    if (!response.ok) return response
    const headers = new Headers(response.headers)
    headers.append('set-cookie', journeyCookie(id))
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
  return Object.assign(given, { [ROUTE_CONTRACT]: contract } as const)
}

/**
 * The request id the caller sent, when it looks like one, or a new one:
 * what defineRoute answers with, so a 404 from here reads like any
 * other.
 */
export function callerRequestId(request: Request): string {
  const given = request.headers.get('x-request-id')
  return given && /^[A-Za-z0-9_.-]{8,64}$/.test(given)
    ? given
    : crypto.randomUUID()
}

/** The same test as defineRoute's for a write with a session. */
export function isCrossSite(request: Request): boolean {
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
