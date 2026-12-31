import 'server-only'

import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'

import { isDemoPersonaId } from '~domain/demo/person-fixed'
import { demoMode } from '~server/demo/mode'
import { VISITOR_ID_PATTERN } from '~server/demo/strangers'

/**
 * How the demo page signs a visitor in as a persona, or as the new
 * customer they started before, with no password.
 *
 * A server-only endpoint of the demo's own Better Auth instance
 * (src/server/demo/sign-in.ts): the library never routes it over HTTP
 * (SERVER_ONLY), and the app's list of served endpoints leaves it out
 * as well. It makes the session through the library's own internal
 * adapter and sets the signed session cookie through the library's own
 * helper, as its sign-in endpoints do, so the session is like any
 * other. Nothing hashes a password: a visitor can pick a persona as
 * often as the route's limits let them, and it costs no more than a
 * session row.
 *
 * It answers for the id of a persona or of a visitor's customer only, in
 * demo mode only. The route has checked the persona, or that this browser
 * started the customer, before it calls this.
 */
export function demoSessions() {
  return {
    id: 'demo-sessions',
    endpoints: {
      createDemoSession: createAuthEndpoint(
        '/demo/create-session',
        {
          method: 'POST',
          body: z.object({ userId: z.string().min(1) }),
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const { userId } = ctx.body
          const isOfTheDemo =
            isDemoPersonaId(userId) || VISITOR_ID_PATTERN.test(userId)
          if (!demoMode() || !isOfTheDemo) {
            throw new APIError('NOT_FOUND')
          }
          const user = await ctx.context.internalAdapter.findUserById(userId)
          if (!user) throw new APIError('NOT_FOUND')
          const session = await ctx.context.internalAdapter.createSession(
            user.id
          )
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ userId: user.id })
        }
      ),
    },
  } satisfies BetterAuthPlugin
}
