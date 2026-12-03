import 'server-only'

import type { Persona } from '~domain/demo/personas'
import {
  hasSessionCookie,
  SESSION_COOKIE_NAMES,
} from '~lib/auth/session-cookie'
import { getBetterAuth, type BetterAuth } from '~server/auth/better-auth/auth'
import { totpCode, totpStep } from '~server/auth/better-auth/totp'

import { PERSONA_PASSWORD, personaTotpSecret } from './credentials'

/**
 * How the demo signs a visitor in as someone, without a form.
 *
 * It takes the same two steps the sign-in form does, through Better
 * Auth's own server API: the email and password, then the code of the
 * authenticator app for a user who has one. Better Auth makes the
 * session, the row and the cookie, exactly as it does for the form, so
 * nothing else in the app can tell the difference. Nothing here writes
 * a session by hand.
 *
 * Demo mode runs on Better Auth only (demoModeProblems in env.ts), so
 * this is the one place outside src/server/auth that calls it. The
 * password and the secrets come from credentials.ts and never leave
 * the server: what goes back to the browser is the session cookie.
 */

// The instance the demo signs in through. A test points it at its own
// with setDemoAuth, and puts it back with undefined. The app never does.
let replaced: BetterAuth | undefined

export function demoAuth(): BetterAuth {
  return replaced ?? getBetterAuth()
}

/** For tests only. */
export function setDemoAuth(auth: BetterAuth | undefined) {
  replaced = auth
}

/**
 * What Better Auth records on a new session: where the request came
 * from and the browser. No cookie: the steps below carry their own.
 */
function forwardedHeaders(request: Headers): Headers {
  const headers = new Headers()
  for (const name of ['user-agent', 'x-forwarded-for', 'x-real-ip']) {
    const value = request.get(name)
    if (value) headers.set(name, value)
  }
  return headers
}

/** The cookies a response sets, as a Cookie request header. */
function cookieHeaderOf(response: Headers): string {
  return response
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .filter((pair) => !pair.endsWith('='))
    .join('; ')
}

/** The Set-Cookie value that carries the new session. */
function sessionCookieOf(response: Headers): string {
  const cookie = response
    .getSetCookie()
    .find((value) =>
      SESSION_COOKIE_NAMES.some(
        (name) => value.startsWith(`${name}=`) && !value.startsWith(`${name}=;`)
      )
    )
  if (!cookie) throw new Error('Signing in did not set a session cookie')
  return cookie
}

export interface SignInInput {
  email: string
  password: string
  /** The secret of the user's authenticator app, for the second step. */
  totpSecret?: string
}

/**
 * Signs in with a password, and with a code when the user has an
 * authenticator app, and returns the Set-Cookie value of the new
 * session. Signing in fails loudly: the caller asks for a user that it
 * knows is there, with the credentials it knows are right.
 */
export async function signInWithPassword(
  auth: BetterAuth,
  input: SignInInput,
  requestHeaders: Headers
): Promise<{ sessionCookie: string }> {
  const headers = forwardedHeaders(requestHeaders)
  const first = await auth.api.signInEmail({
    body: { email: input.email, password: input.password, rememberMe: true },
    headers,
    returnHeaders: true,
  })
  if (!('twoFactorRedirect' in first.response)) {
    return { sessionCookie: sessionCookieOf(first.headers) }
  }
  if (input.totpSecret === undefined) {
    throw new Error('The user has an authenticator app and no secret was given')
  }

  // The code of this moment, by the clock Better Auth checks it with.
  // The second step carries the cookie the first one set, as the
  // browser does between the two screens of the form.
  const code = await totpCode(input.totpSecret, totpStep(new Date()))
  const secondHeaders = new Headers(headers)
  secondHeaders.set('cookie', cookieHeaderOf(first.headers))
  const second = await auth.api.verifyTOTP({
    body: { code },
    headers: secondHeaders,
    returnHeaders: true,
  })
  return { sessionCookie: sessionCookieOf(second.headers) }
}

/** Signs in as a demo persona, with the credentials kept on the server. */
export function signInAsPersona(
  auth: BetterAuth,
  persona: Persona,
  requestHeaders: Headers
): Promise<{ sessionCookie: string }> {
  return signInWithPassword(
    auth,
    {
      email: persona.email,
      password: PERSONA_PASSWORD,
      ...(persona.authenticator
        ? { totpSecret: personaTotpSecret(persona) }
        : {}),
    },
    requestHeaders
  )
}

/**
 * Ends the session a request carries, if it carries one, through Better
 * Auth's sign-out. Signing in as someone else replaces the session, and
 * the old one must not stay alive behind it.
 */
export async function endSessionOf(
  auth: BetterAuth,
  requestHeaders: Headers
): Promise<void> {
  const cookies = new Set(
    (requestHeaders.get('cookie') ?? '')
      .split(';')
      .map((pair) => pair.split('=')[0]?.trim())
  )
  if (!hasSessionCookie(cookies)) return
  await auth.api.signOut({ headers: requestHeaders })
}
