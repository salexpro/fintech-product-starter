import 'server-only'

import type { BetterAuthPlugin } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from 'better-auth/api'

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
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
  // The code at sign-in. The code that confirms enrolment goes to a route of
  // the app, which makes the backup codes with it (recovery.ts)
  'POST /two-factor/verify-totp',
  // Sign-in with a passkey, in two halves. The plugin's endpoints for
  // adding, listing, renaming and deleting one are not served: the app
  // has routes of its own, behind step-up and audited (passkeys.ts).
  'GET /passkey/generate-authenticate-options',
  'POST /passkey/verify-authentication',
]

/** Served only while sign-up is turned on. */
export const SIGN_UP_ENDPOINT = 'POST /sign-up/email'

/**
 * Not served over HTTP in demo mode. Nobody in the demo signs in with a
 * password: the demo people are entered from the demo page, which
 * signs them in through the server API, and a visitor who started as a
 * new customer never saw theirs. Served, the password form would let
 * anyone spend the hosting allowance one password hash at a time, and
 * reach a demo person's second factor with their public password. No
 * demo person has a passkey either, and a visitor's is for step-up. A
 * new customer starts an authenticator app through the demo's own
 * route, which calls Better Auth on the server.
 */
export const DEMO_CLOSED_ENDPOINTS: readonly string[] = [
  'POST /sign-in/email',
  'POST /two-factor/enable',
  'GET /passkey/generate-authenticate-options',
  'POST /passkey/verify-authentication',
]

const VERIFY_TOTP_PATH = '/two-factor/verify-totp'
const ENABLE_PATH = '/two-factor/enable'
const PASSKEY_SIGN_IN_PATH = '/passkey/verify-authentication'

/** What a credential id looks like: at most 1023 bytes, in base64url. */
const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,1364}$/

export const CODE_FOR_SIGN_IN_ONLY = 'CODE_FOR_SIGN_IN_ONLY'
export const NO_TRUSTED_DEVICES = 'NO_TRUSTED_DEVICES'
export const PASSKEY_SIGN_IN_FAILED = 'PASSKEY_SIGN_IN_FAILED'

/** The one answer to a passkey sign-in that did not work. */
const PASSKEY_REFUSAL = {
  code: PASSKEY_SIGN_IN_FAILED,
  message: 'That passkey did not work.',
}

/**
 * Serves the listed endpoints and nothing else, and closes one of them
 * to a caller who has no use for it.
 *
 * `/two-factor/verify-totp` is for the code at sign-in, when there is no
 * session yet. Called inside a session it would only say whether a code is
 * right. It does that with no count of wrong tries and no memory of used
 * codes, which makes it a way to guess codes outside the step-up limit. So
 * that caller is refused, with the same answer for a right and a wrong
 * code. So is one who asks not to be asked for a code again for a month
 * (`trustDevice`): that would outlive the code, the phone and a recovery.
 *
 * It also gives every refused passkey sign-in one answer. The plugin
 * says whether it knows the passkey, which is nobody's business before
 * they have signed in.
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
      const endpoint = `${request.method} ${path}`
      if (
        served.has(endpoint) &&
        !(demoMode() && DEMO_CLOSED_ENDPOINTS.includes(endpoint))
      ) {
        return
      }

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
          // A demo person is shared by every visitor. One who set up an
          // authenticator would lock the others out of that person
          // until the nightly reset. The route that confirms one refuses
          // them too (src/server/demo/persona-guard.ts).
          matcher: (context) => context.path === ENABLE_PATH,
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
            const body = context.body as { trustDevice?: unknown } | null
            if (body?.trustDevice) {
              throw new APIError('BAD_REQUEST', {
                code: NO_TRUSTED_DEVICES,
                message: 'A code is asked for at every sign-in.',
              })
            }
            // At sign-in there is no session yet, so this finds none
            if (await getSessionFromCtx(context)) {
              throw new APIError('FORBIDDEN', {
                code: CODE_FOR_SIGN_IN_ONLY,
                message: 'This is for the code at sign-in.',
              })
            }
          }),
        },
        {
          // The plugin looks the id up as it came, and Postgres refuses
          // some text outright, such as a NUL, which would be a 500
          matcher: (context) => context.path === PASSKEY_SIGN_IN_PATH,
          handler: createAuthMiddleware(async (context) => {
            const body = context.body as { response?: { id?: unknown } } | null
            const id = body?.response?.id
            if (typeof id !== 'string' || !CREDENTIAL_ID.test(id)) {
              throw new APIError('UNAUTHORIZED', PASSKEY_REFUSAL)
            }
          }),
        },
      ],
      after: [
        {
          matcher: (context) => context.path === PASSKEY_SIGN_IN_PATH,
          handler: createAuthMiddleware(async (context) => {
            const { returned } = context.context
            if (!isAPIError(returned) || returned.statusCode >= 500) return
            // A whole response and not an APIError: the library keeps
            // the status of the first refusal for a new error, and the
            // plugin's two statuses tell what the code no longer does
            return Response.json(PASSKEY_REFUSAL, { status: 401 })
          }),
        },
      ],
    },
  }
}
