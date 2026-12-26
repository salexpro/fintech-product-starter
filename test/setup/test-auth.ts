import type { AuthAdapter, ProvisionUserInput } from '~server/auth/adapter'
import { createBetterAuthAdapter } from '~server/auth/better-auth/adapter'
import {
  AUTH_BASE_PATH,
  createBetterAuth,
  type BetterAuth,
} from '~server/auth/better-auth/auth'
import { provisionUser } from '~server/auth/better-auth/provision'
import { totpCode, totpStep } from '~server/auth/better-auth/totp'

import type { Db } from '~server/db/client'

import type { TestDb } from './test-db'

export const TEST_ORIGIN = 'http://localhost:3000'

/** Long enough for the env check, and obviously not a real secret. */
export const TEST_AUTH_SECRET = 'test-only-test-only-test-only-test-only'

export interface TestAuth {
  auth: BetterAuth
  adapter: AuthAdapter
}

const hashes = new Map<string, Promise<string>>()
const checks = new Map<string, Promise<boolean>>()

/** What is known under the key, or else what the work brings. */
function once<Value>(
  known: Map<string, Promise<Value>>,
  key: string,
  work: () => Promise<Value>
): Promise<Value> {
  const value = known.get(key) ?? work()
  known.set(key, value)
  return value
}

/**
 * Hashes each password once in a test file, and checks it once. Both are slow
 * on purpose, nearly every test signs somebody in, and most of the users have
 * the same password. The functions stay the real ones.
 */
async function rememberPasswords(auth: BetterAuth): Promise<void> {
  const { password } = await auth.$context
  const { hash, verify } = password
  password.hash = (plain) => once(hashes, plain, () => hash(plain))
  password.verify = (input) =>
    once(checks, JSON.stringify([input.hash, input.password]), () =>
      verify(input)
    )
}

/** Better Auth and its adapter on a test database. */
export function createTestAuth(
  t: TestDb,
  options: {
    rateLimit?: boolean
    signUpEnabled?: boolean
    trustLocalOrigin?: boolean
    /** The public address of the site. */
    baseUrl?: string
    /** The pool apart from the requests' own. The test's `db` by default. */
    immediateDb?: Db
  } = {}
): TestAuth {
  const auth = createBetterAuth({
    db: t.db,
    secret: TEST_AUTH_SECRET,
    baseUrl: options.baseUrl ?? TEST_ORIGIN,
    signUpEnabled: options.signUpEnabled ?? false,
    rateLimit: options.rateLimit ?? false,
    trustLocalOrigin: options.trustLocalOrigin ?? false,
    log: false,
  })
  void rememberPasswords(auth)
  return {
    auth,
    adapter: createBetterAuthAdapter({
      auth,
      db: t.db,
      immediateDb: options.immediateDb,
    }),
  }
}

let userCount = 0

/** A user who can sign in. Give `totpSecret` for one with a second factor. */
export async function createTestUser(
  { auth }: TestAuth,
  t: TestDb,
  overrides: Partial<ProvisionUserInput> = {}
) {
  userCount += 1
  const id = overrides.id ?? `user_${userCount}_${Date.now()}`
  const input: ProvisionUserInput = {
    id,
    email: `${id}@example.org`,
    name: `Test user ${userCount}`,
    password: 'test-only-test-only',
    ...overrides,
  }
  const user = await provisionUser(auth, t.db, input)
  return { ...user, password: input.password, totpSecret: input.totpSecret }
}

/** The code an authenticator holding `secret` shows at `now`. */
export function currentTotp(secret: string, now: Date = new Date()) {
  return totpCode(secret, totpStep(now))
}

/** Sends a request to a Better Auth endpoint, as a browser would. */
export function callAuth(
  { auth }: TestAuth,
  path: string,
  init: {
    body?: unknown
    cookie?: string
    headers?: HeadersInit
    /** The address the request is sent to. The site's own by default. */
    sentTo?: string
  } = {}
): Promise<Response> {
  const sentTo = init.sentTo ?? TEST_ORIGIN
  const headers = new Headers(init.headers)
  if (!headers.has('origin')) headers.set('origin', sentTo)
  if (init.cookie) headers.set('cookie', init.cookie)
  if (init.body !== undefined) headers.set('content-type', 'application/json')
  return auth.handler(
    new Request(`${sentTo}${AUTH_BASE_PATH}${path}`, {
      method: init.body === undefined ? 'GET' : 'POST',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
  )
}

/** The cookies a response sets, as a Cookie request header. */
export function cookiesOf(response: Response, previous = ''): string {
  const jar = new Map<string, string>()
  for (const pair of previous.split('; ').filter(Boolean)) {
    const [name, ...value] = pair.split('=')
    jar.set(name, value.join('='))
  }
  for (const cookie of response.headers.getSetCookie()) {
    const [pair, ...attributes] = cookie.split('; ')
    const [name, ...value] = pair.split('=')
    const expired = attributes.some((attribute) =>
      /^max-age=0$/i.test(attribute)
    )
    if (expired || value.join('=') === '') jar.delete(name)
    else jar.set(name, value.join('='))
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

/**
 * Signs a user in through the real endpoints, second factor included,
 * and returns the Cookie header of the new session.
 */
export async function signIn(
  testAuth: TestAuth,
  user: { email: string; password: string; totpSecret?: string }
): Promise<string> {
  const first = await callAuth(testAuth, '/sign-in/email', {
    body: { email: user.email, password: user.password },
  })
  if (!first.ok) throw new Error(`Sign-in failed with ${first.status}`)
  let cookie = cookiesOf(first)

  if (user.totpSecret) {
    const second = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: await currentTotp(user.totpSecret) },
    })
    if (!second.ok)
      throw new Error(`Second factor failed with ${second.status}`)
    cookie = cookiesOf(second, cookie)
  }
  return cookie
}

/** Request headers that carry a session. */
export function sessionHeaders(cookie: string): Headers {
  return new Headers({ cookie, origin: TEST_ORIGIN })
}

/** Whose session a cookie carries, and which: what a grant is tied to. */
export async function sessionOf(
  { adapter }: TestAuth,
  { cookie }: { cookie: string }
): Promise<{ userId: string; sessionId: string }> {
  const session = await adapter.getSession(sessionHeaders(cookie))
  if (!session) throw new Error('The cookie carries no session')
  return { userId: session.user.id, sessionId: session.id }
}
