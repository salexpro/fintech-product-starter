import 'server-only'

import type { BetterAuthPlugin } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api'

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import { PERSONAS } from '~domain/demo/personas'
import {
  DEMO_ERROR_CODES,
  PERSONA_SIGN_IN_FORM_COPY,
} from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'
import { demoMode } from '~server/demo/mode'
import { problemResponse } from '~server/http/problem'

/**
 * The Better Auth endpoints this app serves, as "METHOD /path" below the
 * auth base path. The list is closed: anything else answers 404.
 *
 * Better Auth registers many more endpoints than the app uses: listing
 * and ending sessions, changing the password, showing the authenticator
 * secret again, turning the second factor off, making backup codes. Each
 * of them asks for the session, or for the session and the password, and
 * nothing more. Served as they are, they would be ways around step-up
 * that leave no audit row. A stolen session could sign the owner out
 * everywhere, and a stolen session with the password could read the
 * authenticator secret and pass every step-up check.
 *
 * A closed list also covers what is not written yet: an endpoint that a
 * later version of Better Auth or a new plugin adds stays unreachable
 * until someone lists it here on purpose. A feature that needs one of
 * the others gets its own route behind step-up, which calls Better Auth
 * on the server.
 */
export const SERVED_ENDPOINTS: readonly string[] = [
  'GET /get-session',
  'POST /sign-in/email',
  'POST /sign-out',
  // Starts enrolment. Better Auth refuses it once an authenticator is
  // confirmed, so it cannot replace one.
  'POST /two-factor/enable',
  // The code at sign-in, and the code that confirms enrolment
  'POST /two-factor/verify-totp',
]

/** Served only while sign-up is turned on. */
export const SIGN_UP_ENDPOINT = 'POST /sign-up/email'

const VERIFY_TOTP_PATH = '/two-factor/verify-totp'
const SIGN_IN_PATH = '/sign-in/email'
const ENABLE_PATH = '/two-factor/enable'

export const SECOND_FACTOR_ALREADY_SET_UP = 'SECOND_FACTOR_ALREADY_SET_UP'

/**
 * Serves the listed endpoints and nothing else, and closes one of them
 * to a caller who has no use for it.
 *
 * `/two-factor/verify-totp` has two jobs: the code at sign-in, when
 * there is no session yet, and the code that confirms enrolment. Called
 * inside the session of a user whose authenticator is already confirmed,
 * it would only say whether a code is right. It does that with no count
 * of wrong tries and no memory of used codes, which makes it a way to
 * guess codes outside the step-up limit. So that caller is refused,
 * with the same answer for a right and a wrong code.
 */
export function servedEndpoints(options: {
  basePath: string
  signUpEnabled: boolean
}): BetterAuthPlugin {
  const served = new Set(SERVED_ENDPOINTS)
  if (options.signUpEnabled) served.add(SIGN_UP_ENDPOINT)

  return {
    id: 'served-endpoints',

    // Runs before the router, for requests over HTTP only. Server code
    // that calls Better Auth directly is not affected.
    onRequest: async (request) => {
      const { pathname } = new URL(request.url)
      const path = pathname.startsWith(options.basePath)
        ? pathname.slice(options.basePath.length)
        : pathname
      if (served.has(`${request.method} ${path}`)) return

      return {
        response: problemResponse({
          status: 404,
          code: API_ERROR_CODES.not_found,
          detail: 'There is nothing at this address.',
        }),
      }
    },

    hooks: {
      before: [
        {
          // In the demo a person is entered from the demo page only,
          // which signs in through the server API with no request. A
          // demo person's public password typed into the form would be
          // a way to their second factor, and wrong codes there a way
          // to keep every visitor out of them.
          matcher: (context) => context.path === SIGN_IN_PATH,
          handler: createAuthMiddleware(async (context) => {
            if (!demoMode() || !context.request) return
            const email = String(
              (context.body as { email?: unknown } | undefined)?.email ?? ''
            )
              .trim()
              .toLowerCase()
            if (PERSONAS.some((persona) => persona.email === email)) {
              throw new APIError('FORBIDDEN', {
                code: DEMO_ERROR_CODES.persona_sign_in_form,
                message: PERSONA_SIGN_IN_FORM_COPY,
              })
            }
          }),
        },
        {
          // A demo person is shared by every visitor. One who set up an
          // authenticator would lock the others out of that person
          // until the nightly reset. Signing in with the persona's own
          // code has no session yet, and is not refused.
          matcher: (context) =>
            context.path === ENABLE_PATH || context.path === VERIFY_TOTP_PATH,
          handler: createAuthMiddleware(async (context) => {
            if (!demoMode()) return
            const session = await getSessionFromCtx(context)
            if (session && isDemoPersonaId(session.user.id)) {
              throw new APIError('FORBIDDEN', {
                code: DEMO_LIMIT_CODES.person_fixed,
                message: DEMO_PERSON_FIXED_COPY.signIn,
              })
            }
          }),
        },
        {
          matcher: (context) => context.path === VERIFY_TOTP_PATH,
          handler: createAuthMiddleware(async (context) => {
            // At sign-in there is no session yet, so this finds none
            const session = await getSessionFromCtx(context)
            const user = session?.user as
              { twoFactorEnabled?: boolean | null } | undefined
            if (user?.twoFactorEnabled) {
              throw new APIError('FORBIDDEN', {
                code: SECOND_FACTOR_ALREADY_SET_UP,
                message: 'Your authenticator app is already set up.',
              })
            }
          }),
        },
      ],
    },
  }
}
