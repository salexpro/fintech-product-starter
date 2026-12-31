import 'server-only'

import { after } from 'next/server'

import type { Persona } from '~domain/demo/personas'
import {
  hasSessionCookie,
  SESSION_COOKIE_NAMES,
} from '~lib/auth/session-cookie'
import {
  betterAuthConfigFromEnv,
  createBetterAuth,
  type BetterAuth,
  type BetterAuthConfig,
} from '~server/auth/better-auth/auth'
import { totpCode, totpStep } from '~server/auth/better-auth/totp'

/**
 * How the demo signs a visitor in as someone, without a form.
 *
 * A persona is signed in through a server-only endpoint of the demo's
 * own Better Auth instance (src/server/auth/better-auth/demo-sessions.ts):
 * the library's internal adapter makes the session, and its own helper
 * sets the signed cookie, as its sign-in does, so nothing else in the
 * app can tell the difference. No password is checked, so no hash is
 * spent on each pick, and no second factor is asked: the personas' codes
 * are public anyway. A new customer is signed in with the password the
 * server worked out for them, in the two steps of the form, and through
 * that endpoint when their own browser comes back to them. Nothing here
 * writes a session by hand.
 *
 * Demo mode runs on Better Auth only (demoModeProblems in env.ts), so
 * this is the one place outside src/server/auth that calls it. The
 * password and the secrets come from credentials.ts and never leave
 * the server: what goes back to the browser is the session cookie.
 *
 * It runs on an instance of its own, the same in every way but one: it
 * does not copy the cookies of its steps into Next.js's cookie store.
 * The first step sets a cookie for the second, and ending a session
 * expires one. Copied, those would reach the visitor even when signing
 * in is refused, and end the session they had. Here the route sends
 * the one cookie it means to, the new session's, and a refusal sends
 * none.
 */

/** The demo's instance, from a configuration like the app's. */
export function createDemoBetterAuth(config: BetterAuthConfig): BetterAuth {
  return createBetterAuth({
    ...config,
    frameworkCookies: false,
    demoSessions: true,
  })
}

const store = globalThis as typeof globalThis & {
  __acmeDemoAuth?: BetterAuth
}

// A test points the demo at an instance of its own with setDemoAuth,
// and puts it back with undefined. The app never does.
let replaced: BetterAuth | undefined

export function demoAuth(): BetterAuth {
  if (replaced) return replaced
  store.__acmeDemoAuth ??= createDemoBetterAuth(betterAuthConfigFromEnv())
  return store.__acmeDemoAuth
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

/**
 * Better Auth said no to a step that should have worked: the user is not
 * in the state the caller expected, such as a persona with a second
 * factor the demo did not give them. A state of the data, not a bug of
 * the request, so the route answers with a plain refusal.
 */
export class SignInRefusedError extends Error {
  override name = 'SignInRefusedError'

  constructor(public readonly reason: string) {
    super(`Signing in was refused: ${reason}`)
  }
}

/**
 * Runs one step through Better Auth's server API. A refusal it answers
 * with a status of 4xx, such as a wrong code or a locked factor, becomes
 * a SignInRefusedError. Anything else, a database that is down for
 * one, is left as it is.
 */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const status = (error as { statusCode?: unknown } | null)?.statusCode
    if (typeof status === 'number' && status >= 400 && status < 500) {
      throw new SignInRefusedError(`${name} answered ${status}`)
    }
    throw error
  }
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
 * session. Each call makes a session of its own, so two visitors who
 * pick the same persona are signed in twice, apart. When Better Auth
 * refuses a step, or asks for a code and there is no secret to make one
 * from, it throws SignInRefusedError.
 */
export async function signInWithPassword(
  auth: BetterAuth,
  input: SignInInput,
  requestHeaders: Headers
): Promise<{ sessionCookie: string }> {
  const headers = forwardedHeaders(requestHeaders)
  const first = await step('the password', () =>
    auth.api.signInEmail({
      body: { email: input.email, password: input.password, rememberMe: true },
      headers,
      returnHeaders: true,
    })
  )
  if (!('twoFactorRedirect' in first.response)) {
    return { sessionCookie: sessionCookieOf(first.headers) }
  }
  if (input.totpSecret === undefined) {
    throw new SignInRefusedError(
      'a second factor was asked for, and none was given'
    )
  }

  // The code of this moment, by the clock Better Auth checks it with.
  // The second step carries the cookie the first one set, as the
  // browser does between the two screens of the form.
  const code = await totpCode(input.totpSecret, totpStep(new Date()))
  const secondHeaders = new Headers(headers)
  secondHeaders.set('cookie', cookieHeaderOf(first.headers))
  const second = await step('the code', () =>
    auth.api.verifyTOTP({
      body: { code },
      headers: secondHeaders,
      returnHeaders: true,
    })
  )
  return { sessionCookie: sessionCookieOf(second.headers) }
}

/**
 * Signs in as a demo persona, or as a new customer the visitor comes back
 * to: a new session of their own, made on the server with no password. The
 * route has checked who it is first, and that this browser started the
 * customer.
 */
export async function signInAsPersona(
  auth: BetterAuth,
  { id: userId }: Pick<Persona, 'id'>,
  requestHeaders: Headers
): Promise<{ sessionCookie: string }> {
  const made = await step('the session', () =>
    auth.api.createDemoSession({
      body: { userId },
      headers: forwardedHeaders(requestHeaders),
      returnHeaders: true,
    })
  )
  return { sessionCookie: sessionCookieOf(made.headers) }
}

/** How long the session a visitor had goes on once they are someone else. */
const OLD_SESSION_MS = 5_000

/**
 * Ends the session a request carries, if it carries one. Signing in as
 * someone else replaces the session, and the old one must not stay alive
 * behind it. Call it once the new session exists: a refusal leaves the
 * visitor as they were.
 *
 * It ends a few seconds after the answer. The page the visitor is
 * leaving may have a request under way, with the old cookie: one that
 * watches a payment asks every two seconds. An answer that finds no
 * session tells the browser to forget the session cookie, by its name,
 * and that is the new one by then. The visitor would be signed out in the
 * middle of the tour.
 */
export async function endSessionSoon(
  auth: BetterAuth,
  requestHeaders: Headers
): Promise<void> {
  try {
    after(async () => {
      await new Promise((resolve) => setTimeout(resolve, OLD_SESSION_MS))
      await endSessionOf(auth, requestHeaders)
    })
  } catch {
    // Outside a request there is no page that asks, as in a test that
    // calls the route itself
    await endSessionOf(auth, requestHeaders)
  }
}

/** The same at once, through Better Auth's sign-out. */
async function endSessionOf(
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
