import 'server-only'

import type { z } from 'zod'

import { API_ERROR_CODES } from '~lib/api/problem'
import { demoMode } from '~server/demo/mode'
import { isCrossSite } from '~server/demo/route-guard'
import type { RouteContract } from '~server/http/contract'
import type { signInWithBackupCodeContract } from '~server/http/contracts'
import {
  ROUTE_CONTRACT,
  type DefinedRoute,
  type RouteContext,
} from '~server/http/define-route'
import { problemResponse } from '~server/http/problem'

import type { BackIn } from './sign-in'

/**
 * Wraps a route for somebody who is not signed in and wants back in.
 *
 * - A page of another site cannot send it, though there is no session yet to
 *   misuse: two of these routes begin one, and nobody should be signed in
 *   behind their back.
 * - In demo mode it is not there, as the sign-in form is not: nobody signs
 *   in to the demo with a password (served-endpoints.ts).
 */
export function wayBackIn<Contract extends RouteContract>(
  route: DefinedRoute<Contract>
): DefinedRoute<Contract> {
  const guarded = async (request: Request, context: RouteContext) => {
    const refuse = (status: number, code: 'NOT_FOUND' | 'CROSS_SITE_REQUEST') =>
      problemResponse(
        {
          status,
          code,
          detail:
            code === 'NOT_FOUND'
              ? 'There is nothing at this address.'
              : 'This request came from another site.',
        },
        { requestId: crypto.randomUUID() }
      )
    if (demoMode()) return refuse(404, API_ERROR_CODES.not_found)
    if (isCrossSite(request)) {
      return refuse(403, API_ERROR_CODES.cross_site_request)
    }
    return route(request, context)
  }
  return Object.assign(guarded, {
    [ROUTE_CONTRACT]: route[ROUTE_CONTRACT],
  } as const)
}

type BackInBody = z.input<
  (typeof signInWithBackupCodeContract)['responses'][200]['body']
>

/** A person who is back in, as the two routes that end there answer. */
export const backInAnswer = (back: BackIn) => ({
  status: 200 as const,
  body: {
    nothingLeavesUntil: back.holdsUntil.toISOString(),
    needsAuthenticator: back.isWithoutApp,
    backupCodesLeft: back.codesLeft,
  } satisfies BackInBody,
  headers: { 'set-cookie': back.session.cookie },
})
