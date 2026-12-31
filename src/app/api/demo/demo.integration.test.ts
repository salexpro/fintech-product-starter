import { and, count, desc, eq, like } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import { AUTHENTICATOR_SETUPS_PER_VISITOR } from '~domain/demo/visitors'
import {
  VISITORS_PER_ADDRESS_PER_DAY,
  VISITORS_PER_DAY,
} from '~domain/demo/visitors'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { EnvError } from '~lib/env'
import type { Problem } from '~lib/api/problem'
import { createBetterAuth } from '~server/auth/better-auth/auth'
import { provisionUser } from '~server/auth/better-auth/provision'
import {
  decodeStoredSecret,
  totpCode,
  totpStep,
} from '~server/auth/better-auth/totp'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { seedPersonas } from '~server/db/seed'
import {
  authAccount,
  authSession,
  authTwoFactor,
  authUser,
  customers,
  demoJourneys,
  rateLimitBuckets,
  userRoles,
} from '~server/db/schema'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'
import { journeyCookieName, journeyCookieValue } from '~server/demo/journeys'
import { markDemoDatabase } from '~server/demo/meta'
import { visitorsOf } from '~server/demo/own-visitors'
import { tablesToEmpty } from '~server/demo/reset'
import { createDemoBetterAuth, setDemoAuth } from '~server/demo/sign-in'
import { visitorCapKeys, visitorPassword } from '~server/demo/visitor'
import { windowStart } from '~server/http/rate-limit'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime, type RouteRuntime } from '~server/http/runtime'
import {
  callAuth,
  cookiesOf,
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn as signInThroughTheForm,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getMe } from '../v1/me/route'
import { PUT as saveOnboardingDraft } from '../v1/onboarding/draft/route'
import { GET as getOnboarding } from '../v1/onboarding/route'
import { GET as listStepUpMethods } from '../v1/step-up/methods/route'
import { POST as confirmAuthenticator } from '../v1/me/authenticator/confirm/route'
import { POST as startOtherAuthenticator } from '../v1/me/authenticator/other/route'
import { POST as renewBackupCodes } from '../v1/me/backup-codes/route'
import { POST as signInWithBackupCode } from '../v1/recovery/backup-code/route'
import { POST as readPasswordLink } from '../v1/recovery/password-link/read/route'
import { POST as askForNewPassword } from '../v1/recovery/password-link/route'
import { POST as setNewPassword } from '../v1/recovery/password/route'
import { POST as verifyStepUp } from '../v1/step-up/verify/route'
import { GET as getDemoAuthenticator } from './authenticator/route'
import { GET as getDemoTour } from './tour/route'
import { POST as signInAsPersona } from './sign-in/route'
import { POST as startDemoAuthenticatorSetup } from './authenticator/setup/route'
import { POST as continueAsDemoVisitor } from './visitors/continue/route'
import { POST as startDemoVisitor } from './visitors/route'

// The demo's routes, called the way Next.js calls them, on a real
// database with the demo people seeded and real Better Auth sessions.

const demo = vi.hoisted(() => ({ on: true }))

/**
 * Users who are not personas share this test's demo database. Each gets
 * an id in the namespace of the world's made-up customers, as the demo
 * makes them: anyone else would be someone the demo did not make, and
 * the demo's routes would rightly refuse the whole database.
 */
const OTHER_IDS = ['one', 'two', 'three', 'four', 'five'].map(
  (word) => `world_test_${word}`
)
let otherIds = 0
const otherId = () => OTHER_IDS[otherIds++]

/**
 * Runs `work` with demo mode off for the moment, then puts it back. In
 * demo mode the password form is not served over HTTP, so a test that
 * needs a session made by the form makes it this way.
 */
async function withDemoOff<T>(work: () => Promise<T>): Promise<T> {
  const was = demo.on
  demo.on = false
  try {
    return await work()
  } finally {
    demo.on = was
  }
}
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

// The framework's cookie store, as a route sees it. The demo's routes
// send their cookie on the response and never write here: what is
// written here reaches the browser whatever the route answers.
const frameworkCookies = vi.hoisted(() => ({ written: [] as string[] }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: () => undefined,
    getAll: () => [],
    has: () => false,
    set: (name: string) => frameworkCookies.written.push(name),
    delete: (name: string) => frameworkCookies.written.push(name),
  }),
}))

type Handler = (request: Request, context: RouteContext) => Promise<Response>

let t: TestDb
let testAuth: TestAuth
let clock = new Date()

/** The demo's own instance, made as the app makes it, on a test database. */
const demoInstanceFor = (db: TestDb) =>
  createDemoBetterAuth({
    db: db.db,
    secret: TEST_AUTH_SECRET,
    baseUrl: TEST_ORIGIN,
    signUpEnabled: false,
    rateLimit: false,
    log: false,
  })

const runtime = (): Partial<RouteRuntime> => ({
  databaseConfigured: true,
  db: t.db,
  auth: testAuth.adapter,
  stepUpEnforcement: 'on',
  now: () => clock,
})

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  setRouteRuntime(runtime())
  setDemoAuth(demoInstanceFor(t))
  await seedPersonas(t.db, (db, input) =>
    provisionUser(testAuth.auth, db, input)
  )
  // The demo's database, as pnpm demo:seed leaves it
  await withTx(t.db, (tx) => markDemoDatabase(tx, new Date()))
})

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  demo.on = true
  frameworkCookies.written = []
})

afterEach(() => {
  expect(frameworkCookies.written).toEqual([])
})

let address = 0

interface CallOptions {
  cookie?: string
  body?: unknown
  /** The address the request comes from. A new one for each call by default. */
  from?: string
  headers?: Record<string, string>
  path?: string
}

/** Calls a route as a browser on the site would. */
function call(
  handler: Handler,
  method: string,
  path: string,
  options: CallOptions = {}
) {
  address += 1
  const headers = new Headers({
    origin: TEST_ORIGIN,
    'x-forwarded-for': options.from ?? `203.0.113.${address % 250}`,
    'user-agent': 'demo-test',
    ...options.headers,
  })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  return handler(
    new Request(`${TEST_ORIGIN}${options.path ?? path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve({}) }
  )
}

const signIn = (persona: string, options: CallOptions = {}) =>
  call(signInAsPersona, 'POST', '/api/demo/sign-in', {
    body: { persona },
    ...options,
  })

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

/** The session cookie a response sets, as a Cookie request header. */
const cookieOf = (response: Response) => cookiesOf(response)

/** What the journey cookie holds: the id, and the server's HMAC of it. */
const SIGNED_JOURNEY = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/

/** The journey a response gives the browser, or null when it gives none. */
function journeyOf(response: Response): string | null {
  const name = `${journeyCookieName()}=`
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(name))
  return cookie ? cookie.slice(name.length).split(';')[0] : null
}

/** Every value that must never reach a browser. */
const SECRETS = [
  PERSONA_PASSWORD,
  ...PERSONAS.map((persona) => personaTotpSecret(persona)),
]

/** The raw body, checked for the credentials before anything else. */
async function rawText(response: Response) {
  const text = await response.clone().text()
  for (const secret of SECRETS) expect(text).not.toContain(secret)
  return text
}

const byKey = (key: string) => PERSONAS.find((p) => p.key === key)!

const sessionsOf = (userId: string) =>
  t.db
    .select({ id: authSession.id })
    .from(authSession)
    .where(eq(authSession.userId, userId))

/** Each route of the demo, with a request it would answer in demo mode. */
const routes: Record<
  string,
  { handler: Handler; method: string; path: string; body?: unknown }
> = {
  signInAsPersona: {
    handler: signInAsPersona,
    method: 'POST',
    path: '/api/demo/sign-in',
    body: { persona: 'jordan' },
  },
  getDemoAuthenticator: {
    handler: getDemoAuthenticator,
    method: 'GET',
    path: '/api/demo/authenticator',
  },
  getDemoTour: {
    handler: getDemoTour,
    method: 'GET',
    path: '/api/demo/tour',
  },
  startDemoVisitor: {
    handler: startDemoVisitor,
    method: 'POST',
    path: '/api/demo/visitors',
  },
  continueAsDemoVisitor: {
    handler: continueAsDemoVisitor,
    method: 'POST',
    path: '/api/demo/visitors/continue',
    body: { visitor: 'visitor_0000000000000001' },
  },
  startDemoAuthenticatorSetup: {
    handler: startDemoAuthenticatorSetup,
    method: 'POST',
    path: '/api/demo/authenticator/setup',
  },
}

const callRoute = (operationId: string, options: CallOptions = {}) => {
  const { handler, method, path, body } = routes[operationId]
  return call(handler, method, path, { body, ...options })
}

describe('the routes of the demo', () => {
  it('are all tested here', () => {
    expect(
      contracts
        .filter((contract) => contract.path.startsWith('/api/demo/'))
        .map((contract) => contract.operationId)
        .sort()
    ).toEqual(Object.keys(routes).sort())
  })

  it.each(Object.keys(routes))(
    '%s answers 404 outside demo mode, and counts nothing',
    async (operationId) => {
      const cookie = cookieOf(await signIn('jordan'))
      demo.on = false
      const from = `198.51.100.${Object.keys(routes).indexOf(operationId) + 1}`
      const response = await callRoute(operationId, { cookie, from })
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
      expect(response.headers.get('set-cookie')).toBeNull()

      // Not even a bad request, or one with no session, gets further
      const bad =
        routes[operationId].method === 'GET'
          ? { path: `${routes[operationId].path}?persona=nobody` }
          : { body: { persona: 'nobody', password: 'x' } }
      for (const options of [{ from, ...bad }, { from }]) {
        expect((await callRoute(operationId, options)).status).toBe(404)
      }

      const counted = await t.db
        .select()
        .from(rateLimitBuckets)
        .where(like(rateLimitBuckets.key, `%${operationId}%${from}`))
      expect(counted).toEqual([])
    }
  )

  it.each(Object.keys(routes))(
    '%s answers 404 outside demo mode with the request id the caller sent',
    async (operationId) => {
      demo.on = false
      const response = await callRoute(operationId, {
        headers: { 'x-request-id': 'caller-chose-this-id' },
      })
      expect(response.status).toBe(404)
      expect(response.headers.get('x-request-id')).toBe('caller-chose-this-id')
      expect((await problemOf(response)).requestId).toBe('caller-chose-this-id')
    }
  )

  it.each(Object.keys(routes))(
    '%s says so calmly when the deployment has no database',
    async (operationId) => {
      setRouteRuntime({
        databaseConfigured: false,
        get db(): never {
          throw new EnvError('DATABASE_URL is not set')
        },
        get auth(): never {
          throw new EnvError('DATABASE_URL is not set')
        },
        stepUpEnforcement: 'on',
        now: () => clock,
      })
      try {
        const response = await callRoute(operationId)
        expect(response.status).toBe(503)
        expect((await problemOf(response)).code).toBe('DATABASE_NOT_CONFIGURED')
      } finally {
        setRouteRuntime(runtime())
      }
    }
  )
})

describe('signing in as a persona', () => {
  it.each(PERSONAS.map((persona) => [persona.key, persona] as const))(
    'gives %s a session with their roles, as the form would',
    async (_, persona: Persona) => {
      const response = await signIn(persona.key)
      expect(response.status).toBe(200)
      await rawText(response)
      expect(await response.json()).toEqual({
        persona: persona.key,
        name: persona.name,
        signedInAt: clock.toISOString(),
      })

      const cookie = cookieOf(response)
      const session = await testAuth.adapter.getSession(new Headers({ cookie }))
      expect(session?.user).toMatchObject({
        id: persona.id,
        email: persona.email,
        twoFactorEnabled: persona.authenticator,
      })

      const me = await call(getMe as Handler, 'GET', '/api/v1/me', { cookie })
      expect(me.status).toBe(200)
      expect(await me.json()).toMatchObject({
        user: { id: persona.id },
        roles: [...persona.roles],
        credentialKind: 'session',
      })
    }
  )

  it.each(['riley', 'morgan', 'avery'])(
    'lets %s, who is staff, pass a step-up afterwards',
    async (key) => {
      const persona = byKey(key)
      const cookie = cookieOf(await signIn(key))
      clock = new Date(clock.getTime() + 30_000)
      const response = await call(
        verifyStepUp as Handler,
        'POST',
        '/api/v1/step-up/verify',
        {
          cookie,
          body: {
            scope: 'security:change',
            method: 'totp',
            code: await currentTotp(personaTotpSecret(persona), clock),
          },
        }
      )
      expect(response.status).toBe(200)
    }
  )

  it('replaces the session the visitor had, which ends', async () => {
    const jordan = byKey('jordan')
    const first = cookieOf(await signIn('jordan'))
    const [before] = await testAuth.adapter
      .getSession(new Headers({ cookie: first }))
      .then((session) => [session])
    expect(before?.user.id).toBe(jordan.id)

    const second = await signIn('riley', { cookie: first })
    expect(second.status).toBe(200)
    const cookie = cookiesOf(second, first)

    expect(
      await testAuth.adapter.getSession(new Headers({ cookie: first }))
    ).toBeNull()
    expect((await sessionsOf(jordan.id)).map((row) => row.id)).not.toContain(
      before!.id
    )
    expect(
      (await testAuth.adapter.getSession(new Headers({ cookie })))?.user.id
    ).toBe(byKey('riley').id)
  })

  it('gives the browser a journey of its own, only the server can read, beside the session', async () => {
    const response = await signIn('riley')
    expect(response.status).toBe(200)
    const journey = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${journeyCookieName()}=`))
    // Over plain HTTP, as the tests run, it is not Secure, as the
    // session is not: a browser would drop a Secure cookie there
    expect(journey).toMatch(
      /^acme\.demo_journey=[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/
    )
    expect(
      (
        await testAuth.adapter.getSession(
          new Headers({ cookie: cookieOf(response) })
        )
      )?.user.id
    ).toBe(byKey('riley').id)
  })

  it('keeps the journey when the browser switches person, and gives a new browser a new one', async () => {
    const first = await signIn('jordan')
    const journey = journeyOf(first)
    expect(journey).not.toBeNull()

    const second = await signIn('riley', { cookie: cookieOf(first) })
    expect(second.status).toBe(200)
    expect(journeyOf(second)).toBe(journey)

    const elsewhere = await signIn('riley')
    expect(journeyOf(elsewhere)).not.toBeNull()
    expect(journeyOf(elsewhere)).not.toBe(journey)
  })

  it('gives a new journey for a value the server never set', async () => {
    const response = await signIn('riley', {
      cookie: `${journeyCookieName()}=chosen-by-the-visitor`,
    })
    expect(response.status).toBe(200)
    expect(journeyOf(response)).toMatch(SIGNED_JOURNEY)
  })

  it('replaces a journey the server did not sign, whatever its shape', async () => {
    // Plainly fake ids of the right shape: one with no signature, as a
    // sibling subdomain could plant, and one with another id's
    const id = 'p'.repeat(43)
    const signatureOfAnother = journeyCookieValue('q'.repeat(43)).split('.')[1]
    for (const planted of [id, `${id}.${signatureOfAnother}`]) {
      const response = await signIn('riley', {
        cookie: `${journeyCookieName()}=${planted}`,
      })
      expect(response.status).toBe(200)
      const given = journeyOf(response)
      expect(given).toMatch(SIGNED_JOURNEY)
      expect(given?.startsWith(`${id}.`)).toBe(false)
    }

    // One the server signed is kept
    const signed = journeyCookieValue(id)
    const kept = await signIn('riley', {
      cookie: `${journeyCookieName()}=${signed}`,
    })
    expect(journeyOf(kept)).toBe(signed)
  })

  it('gives no journey when it refuses', async () => {
    const response = await signIn('mallory')
    expect(response.status).toBe(422)
    expect(journeyOf(response)).toBeNull()
  })

  it('gives no journey outside demo mode', async () => {
    demo.on = false
    const response = await signIn('riley')
    expect(response.status).toBe(404)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('refuses a name that is not a persona', async () => {
    const response = await signIn('mallory')
    expect(response.status).toBe(422)
    expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it.each([
    { persona: 'jordan', password: PERSONA_PASSWORD },
    { persona: 'jordan', code: '123456' },
    { persona: 'jordan', email: 'jordan.lee@example.org' },
    { email: 'jordan.lee@example.org', password: PERSONA_PASSWORD },
  ])('refuses credentials in the body: %j', async (body) => {
    const sessions = (await sessionsOf(byKey('jordan').id)).length
    const response = await call(signInAsPersona, 'POST', '/api/demo/sign-in', {
      body,
    })
    expect(response.status).toBe(422)
    await rawText(response)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(await sessionsOf(byKey('jordan').id)).toHaveLength(sessions)
  })

  it('refuses a request a browser sent from another site', async () => {
    const response = await signIn('jordan', {
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('CROSS_SITE_REQUEST')
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('says the demo is being set up while the personas are not there', async () => {
    const empty = await createTestDb()
    const emptyAuth = createTestAuth(empty)
    setRouteRuntime({ ...runtime(), db: empty.db, auth: emptyAuth.adapter })
    setDemoAuth(demoInstanceFor(empty))
    try {
      const response = await signIn('jordan')
      expect(response.status).toBe(503)
      const problem = await problemOf(response)
      expect(problem.code).toBe('SERVICE_UNAVAILABLE')
      expect(problem.detail).toBe(
        'The demo is being set up again. Try in a minute.'
      )
      expect(response.headers.get('set-cookie')).toBeNull()
    } finally {
      setRouteRuntime(runtime())
      setDemoAuth(demoInstanceFor(t))
      await empty.close()
    }
  })

  it('gives every visitor who picks the same persona a session of their own', async () => {
    const first = cookieOf(await signIn('jordan'))
    const second = cookieOf(await signIn('jordan'))
    const one = await testAuth.adapter.getSession(
      new Headers({ cookie: first })
    )
    const two = await testAuth.adapter.getSession(
      new Headers({ cookie: second })
    )
    expect(one?.user.id).toBe(byKey('jordan').id)
    expect(two?.user.id).toBe(byKey('jordan').id)
    expect(one!.id).not.toBe(two!.id)

    // One of them signs out, and the other is still signed in
    const out = await callAuth(testAuth, '/sign-out', {
      cookie: first,
      body: {},
    })
    expect(out.status).toBe(200)
    expect(
      await testAuth.adapter.getSession(new Headers({ cookie: first }))
    ).toBeNull()
    expect(
      (await testAuth.adapter.getSession(new Headers({ cookie: second })))?.id
    ).toBe(two!.id)
  })

  describe('a persona who is not as the demo set them up', () => {
    const logged = () =>
      vi
        .mocked(console.error)
        .mock.calls.map(([line]) => JSON.parse(String(line)))
        .filter((entry) => entry.event === 'demo.persona.unavailable')

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => vi.mocked(console.error).mockRestore())

    it('is refused in plain words, and the visitor stays who they were', async () => {
      const sam = byKey('sam')
      // As if Sam had set up an authenticator app of their own
      await provisionUser(testAuth.auth, t.db, {
        id: sam.id,
        email: sam.email,
        name: sam.name,
        password: PERSONA_PASSWORD,
        totpSecret: 'a-secret-the-demo-does-not-know',
      })
      try {
        const before = cookieOf(await signIn('avery'))
        const samSessions = (await sessionsOf(sam.id)).length
        const response = await signIn('sam', { cookie: before })
        expect(response.status).toBe(409)
        const problem = await problemOf(response)
        expect(problem.code).toBe('DEMO_PERSONA_UNAVAILABLE')
        expect(problem.detail).toBe(
          'Sam Patel is not available until the demo starts fresh. Pick someone else.'
        )
        expect(response.headers.get('set-cookie')).toBeNull()
        expect(await sessionsOf(sam.id)).toHaveLength(samSessions)
        // Refused before the visitor's own session was touched
        expect(
          (await testAuth.adapter.getSession(new Headers({ cookie: before })))
            ?.user.id
        ).toBe(byKey('avery').id)
        expect(logged()).toEqual([
          expect.objectContaining({
            persona: 'sam',
            reason: 'their second factor changed',
          }),
        ])
      } finally {
        await t.db.delete(authTwoFactor).where(eq(authTwoFactor.userId, sam.id))
        await t.db
          .update(authUser)
          .set({ twoFactorEnabled: false })
          .where(eq(authUser.id, sam.id))
      }
      expect((await signIn('sam')).status).toBe(200)
    })

    it("does not serve the session maker over HTTP, the demo's own instance included", async () => {
      const instance = demoInstanceFor(t)
      const response = await instance.handler(
        new Request(`${TEST_ORIGIN}/api/auth/demo/create-session`, {
          method: 'POST',
          headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ userId: byKey('morgan').id }),
        })
      )
      expect(response.status).toBe(404)
      expect(response.headers.getSetCookie()).toEqual([])
    })

    it('makes a session through its server API for nobody of the world, in demo mode only', async () => {
      const instance = demoInstanceFor(t)
      const make = (userId: string) =>
        instance.api.createDemoSession({
          body: { userId },
          headers: new Headers(),
        })
      // A customer of the world, in the database, so the library would
      // find them: only the check of the id refuses
      const customer = await createTestUser(testAuth, t, { id: otherId() })
      await expect(make(customer.id)).rejects.toMatchObject({
        statusCode: 404,
      })
      expect(await sessionsOf(customer.id)).toEqual([])
      demo.on = false
      try {
        await expect(make(byKey('morgan').id)).rejects.toMatchObject({
          statusCode: 404,
        })
      } finally {
        demo.on = true
      }
      await expect(make(byKey('morgan').id)).resolves.toMatchObject({
        userId: byKey('morgan').id,
      })
    })

    it('signs in with no password and no second factor, a locked factor and another password included', async () => {
      const jordan = byKey('jordan')
      // As if the provider had locked Jordan's second factor, and the
      // password were another: signing in asks for neither
      await t.db
        .update(authTwoFactor)
        .set({
          failedVerificationCount: 10,
          lockedUntil: new Date(Date.now() + 15 * 60_000),
        })
        .where(eq(authTwoFactor.userId, jordan.id))
      const [credential] = await t.db
        .select({ password: authAccount.password })
        .from(authAccount)
        .where(eq(authAccount.userId, jordan.id))
      await t.db
        .update(authAccount)
        .set({ password: 'not-a-hash-of-anything' })
        .where(eq(authAccount.userId, jordan.id))
      try {
        const response = await signIn('jordan', { from: '192.0.2.91' })
        expect(response.status).toBe(200)
        const session = await testAuth.adapter.getSession(
          new Headers({ cookie: cookieOf(response) })
        )
        expect(session?.user.id).toBe(jordan.id)
        expect(logged()).toEqual([])
      } finally {
        await t.db
          .update(authTwoFactor)
          .set({ failedVerificationCount: 0, lockedUntil: null })
          .where(eq(authTwoFactor.userId, jordan.id))
        await t.db
          .update(authAccount)
          .set({ password: credential.password })
          .where(eq(authAccount.userId, jordan.id))
      }
    })

    it("is refused when their authenticator is not the demo's, never with a 500", async () => {
      const jordan = byKey('jordan')
      // An authenticator the demo's secret no longer matches
      await provisionUser(testAuth.auth, t.db, {
        id: jordan.id,
        email: jordan.email,
        name: jordan.name,
        password: PERSONA_PASSWORD,
        totpSecret: 'another-secret-the-demo-does-not-know',
      })
      try {
        const before = cookieOf(await signIn('avery'))
        const response = await signIn('jordan', { cookie: before })
        expect(response.status).toBe(409)
        await rawText(response)
        expect((await problemOf(response)).code).toBe(
          'DEMO_PERSONA_UNAVAILABLE'
        )
        expect(response.headers.get('set-cookie')).toBeNull()
        expect(logged()).toEqual([
          expect.objectContaining({
            persona: 'jordan',
            reason:
              'their authenticator is not the one the demo gave them, under this AUTH_SECRET',
          }),
        ])
        // Refused before a session was made, and the visitor is still
        // who they were: their session ends only once a new one exists
        expect(
          (await testAuth.adapter.getSession(new Headers({ cookie: before })))
            ?.user.id
        ).toBe(byKey('avery').id)
      } finally {
        await provisionUser(testAuth.auth, t.db, {
          id: jordan.id,
          email: jordan.email,
          name: jordan.name,
          password: PERSONA_PASSWORD,
          totpSecret: personaTotpSecret(jordan),
        })
      }
      expect((await signIn('jordan')).status).toBe(200)
    })
    it('is refused in plain words after AUTH_SECRET was replaced, never with a 500', async () => {
      const jordan = byKey('jordan')
      // Jordan's own secret, written with a key this deployment does not
      // hold, as a reset run before AUTH_SECRET was replaced left it
      const before = createBetterAuth({
        db: t.db,
        secret: 'an-auth-secret-this-deployment-no-longer-holds',
        baseUrl: TEST_ORIGIN,
        signUpEnabled: false,
        rateLimit: false,
        log: false,
      })
      await provisionUser(before, t.db, {
        id: jordan.id,
        email: jordan.email,
        name: jordan.name,
        password: PERSONA_PASSWORD,
        totpSecret: personaTotpSecret(jordan),
      })
      try {
        const response = await signIn('jordan')
        expect(response.status).toBe(409)
        expect((await problemOf(response)).code).toBe(
          'DEMO_PERSONA_UNAVAILABLE'
        )
        expect(response.headers.get('set-cookie')).toBeNull()
        expect(logged()).toEqual([
          expect.objectContaining({
            persona: 'jordan',
            reason:
              'their authenticator is not the one the demo gave them, under this AUTH_SECRET',
          }),
        ])
      } finally {
        await provisionUser(testAuth.auth, t.db, {
          id: jordan.id,
          email: jordan.email,
          name: jordan.name,
          password: PERSONA_PASSWORD,
          totpSecret: personaTotpSecret(jordan),
        })
      }
      expect((await signIn('jordan')).status).toBe(200)
    })
  })

  it('takes an office that looks at the demo together: twenty a minute from one address', async () => {
    const from = '192.0.2.44'
    const statuses: number[] = []
    for (let i = 0; i < 21; i += 1) {
      statuses.push((await signIn('avery', { from })).status)
    }
    expect(statuses).toEqual([...Array<number>(20).fill(200), 429])
    // Another address is not held back
    expect((await signIn('avery', { from: '192.0.2.45' })).status).toBe(200)
  })
})

describe('a former demo database that now holds other people', () => {
  beforeEach(async () => {
    // Someone the demo did not make, as a product would have
    await t.db.insert(userRoles).values({
      userId: 'product_user_1',
      role: 'customer',
      grantedBy: 'ops',
    })
  })
  afterEach(async () => {
    await t.db.delete(userRoles).where(eq(userRoles.userId, 'product_user_1'))
  })

  it('signs nobody in, and answers as the reset does', async () => {
    const sessions = (await sessionsOf(byKey('jordan').id)).length
    const response = await signIn('jordan', { from: '192.0.2.81' })
    expect(response.status).toBe(409)
    const problem = await problemOf(response)
    expect(problem.code).toBe('DEMO_DATABASE_NOT_MARKED')
    expect(problem.detail).toMatch(
      /^This database holds people the demo did not make, in user_roles/
    )
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(await sessionsOf(byKey('jordan').id)).toHaveLength(sessions)
  })

  it('adds no new customer', async () => {
    const users = await t.db.select({ id: authUser.id }).from(authUser)
    const response = await callRoute('startDemoVisitor', {
      from: '192.0.2.82',
    })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('DEMO_DATABASE_NOT_MARKED')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(await t.db.select({ id: authUser.id }).from(authUser)).toEqual(users)
  })
})

describe('the demo authenticator', () => {
  const read = (cookie?: string, path?: string) =>
    callRoute('getDemoAuthenticator', { cookie, path })

  const withAuthenticator = PERSONAS.filter((persona) => persona.authenticator)

  it('is there for all of the personas but Sam, who is new', () => {
    expect(withAuthenticator.map((persona) => persona.key)).toEqual([
      'jordan',
      'dana',
      'casey',
      'riley',
      'morgan',
      'avery',
    ])
  })

  it.each(withAuthenticator.map((persona) => [persona.key, persona] as const))(
    'shows %s the code of the moment, which passes step-up',
    async (_, persona: Persona) => {
      const cookie = cookieOf(await signIn(persona.key))
      clock = new Date(clock.getTime() + 30_000)

      const response = await read(cookie)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const text = await rawText(response)
      const reading = JSON.parse(text) as {
        code: string
        secondsLeft: number
        period: number
        used: boolean
      }
      expect(Object.keys(reading).sort()).toEqual([
        'code',
        'period',
        'secondsLeft',
        'used',
      ])
      expect(reading.used).toBe(false)
      expect(reading.code).toBe(
        await currentTotp(personaTotpSecret(persona), clock)
      )
      expect(reading.period).toBe(30)
      expect(reading.secondsLeft).toBe(
        30 - (Math.floor(clock.getTime() / 1000) % 30)
      )

      // The app's own step-up check takes it
      const verified = await call(
        verifyStepUp as Handler,
        'POST',
        '/api/v1/step-up/verify',
        {
          cookie,
          body: {
            scope: 'security:change',
            method: 'totp',
            code: reading.code,
          },
        }
      )
      expect(verified.status).toBe(200)

      // Used once, it is no good again, and the demo says so. Another
      // visitor as the same person has not used it.
      const usedIn = async (session: string) =>
        ((await (await read(session)).json()) as typeof reading).used
      expect(await usedIn(cookie)).toBe(true)
      expect(await usedIn(cookieOf(await signIn(persona.key)))).toBe(false)
      clock = new Date(clock.getTime() + 30_000)
      expect(await usedIn(cookie)).toBe(false)
    }
  )

  it('never answers for another user, whatever the request asks', async () => {
    const cookie = cookieOf(await signIn('jordan'))
    clock = new Date(clock.getTime() + 30_000)
    const riley = byKey('riley')
    for (const path of [
      '/api/demo/authenticator?persona=riley',
      `/api/demo/authenticator?userId=${riley.id}`,
      '/api/demo/authenticator?key=riley&user=riley',
    ]) {
      const response = await read(cookie, path)
      expect(response.status).toBe(200)
      const { code } = (await response.json()) as { code: string }
      expect(code).toBe(
        await currentTotp(personaTotpSecret(byKey('jordan')), clock)
      )
      expect(code).not.toBe(await currentTotp(personaTotpSecret(riley), clock))
    }
  })

  it('is not there for a persona without an authenticator app', async () => {
    const cookie = cookieOf(await signIn('sam'))
    const response = await read(cookie)
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
  })

  it('is not there for a user who is not a persona, even with an app', async () => {
    const user = await createTestUser(testAuth, t, {
      id: otherId(),
      totpSecret: personaTotpSecret(byKey('jordan')),
    })
    const signedIn = await withDemoOff(() =>
      testAuth.auth.handler(
        new Request(`${TEST_ORIGIN}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ email: user.email, password: user.password }),
        })
      )
    )
    const verified = await testAuth.auth.handler(
      new Request(`${TEST_ORIGIN}/api/auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: {
          origin: TEST_ORIGIN,
          'content-type': 'application/json',
          cookie: cookiesOf(signedIn),
        },
        body: JSON.stringify({
          code: await currentTotp(personaTotpSecret(byKey('jordan'))),
        }),
      })
    )
    const cookie = cookiesOf(verified, cookiesOf(signedIn))
    expect(
      (await testAuth.adapter.getSession(new Headers({ cookie })))?.user.id
    ).toBe(user.id)

    const response = await read(cookie)
    expect(response.status).toBe(404)
    await rawText(response)
  })

  it('asks for a session', async () => {
    const response = await read()
    expect(response.status).toBe(401)
    expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
  })
})

describe('starting as a new customer', () => {
  const start = (options: CallOptions = {}) =>
    callRoute('startDemoVisitor', options)

  const usersNamedVisitor = async () =>
    (
      await t.db
        .select({ n: count() })
        .from(authUser)
        .where(like(authUser.id, 'visitor_%'))
    )[0].n

  /** Day caps start again: a clock in a day nobody has used yet. */
  const nextDay = () => {
    clock = new Date(
      windowStart(clock, 86_400).getTime() + 86_400_000 + 3_600_000
    )
  }

  beforeEach(nextDay)

  it('makes a made-up customer, signed in, with no identity and no authenticator', async () => {
    const response = await start()
    expect(response.status).toBe(201)
    const text = await rawText(response)
    const body = JSON.parse(text) as { name: string }
    expect(Object.keys(body)).toEqual(['name'])
    expect(body.name).toMatch(/^Visitor \d{4}$/)

    const cookie = cookieOf(response)
    const session = await testAuth.adapter.getSession(new Headers({ cookie }))
    expect(session?.user).toMatchObject({
      name: body.name,
      twoFactorEnabled: false,
    })
    expect(session!.user.id).toMatch(/^visitor_[0-9a-f]{16}$/)
    expect(session!.user.email).toMatch(/^visitor-[0-9a-f]{16}@example\.org$/)

    const me = await call(getMe as Handler, 'GET', '/api/v1/me', { cookie })
    expect(await me.json()).toMatchObject({ roles: ['customer'] })
    const customer = await customerOfUser(t.db, session!.user.id)
    expect(customer).toMatchObject({ status: 'active', verifiedAt: null })
    expect(
      await t.db
        .select()
        .from(authTwoFactor)
        .where(eq(authTwoFactor.userId, session!.user.id))
    ).toEqual([])
    const methods = await call(
      listStepUpMethods as Handler,
      'GET',
      '/api/v1/step-up/methods',
      { cookie }
    )
    expect(await methods.json()).toMatchObject({ methods: [] })
    // And no demo authenticator to lean on
    expect((await callRoute('getDemoAuthenticator', { cookie })).status).toBe(
      404
    )
  })

  it('can start onboarding', async () => {
    const cookie = cookieOf(await start())
    const before = await call(
      getOnboarding as Handler,
      'GET',
      '/api/v1/onboarding',
      { cookie }
    )
    expect(before.status).toBe(200)
    expect(await before.json()).toMatchObject({ status: 'not_started' })

    const saved = await call(
      saveOnboardingDraft as Handler,
      'PUT',
      '/api/v1/onboarding/draft',
      {
        cookie,
        headers: { [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() },
        body: {
          residenceCountry: 'PT',
          employmentStatus: 'employed',
          sourceOfFunds: 'salary',
          politicallyExposed: false,
        },
      }
    )
    expect(saved.status).toBe(200)
  })

  it('gives the browser a journey, or keeps the one it holds', async () => {
    const response = await start()
    expect(response.status).toBe(201)
    const journey = journeyOf(response)
    expect(journey).toMatch(SIGNED_JOURNEY)

    const persona = await signIn('riley', { cookie: cookieOf(response) })
    expect(journeyOf(persona)).toBe(journey)

    const again = await start({
      cookie: cookiesOf(persona, cookieOf(response)),
    })
    expect(again.status).toBe(201)
    expect(journeyOf(again)).toBe(journey)
  })

  it('replaces the session the visitor had', async () => {
    const before = cookieOf(await signIn('jordan'))
    const response = await start({ cookie: before })
    expect(response.status).toBe(201)
    expect(
      await testAuth.adapter.getSession(new Headers({ cookie: before }))
    ).toBeNull()
    const after = await testAuth.adapter.getSession(
      new Headers({ cookie: cookiesOf(response, before) })
    )
    expect(after?.user.id).toMatch(/^visitor_/)
  })

  it(`lets one address start ${VISITORS_PER_ADDRESS_PER_DAY} a day, and says why the next is refused`, async () => {
    const from = '192.0.2.80'
    for (let i = 0; i < VISITORS_PER_ADDRESS_PER_DAY; i += 1) {
      expect((await start({ from })).status).toBe(201)
    }
    const users = await usersNamedVisitor()

    const refused = await start({ from })
    expect(refused.status).toBe(429)
    expect(refused.headers.get('set-cookie')).toBeNull()
    const problem = await problemOf(refused)
    expect(problem.code).toBe('DEMO_VISITOR_LIMIT')
    expect(problem.detail).toBe(
      `You have started ${VISITORS_PER_ADDRESS_PER_DAY} new customers today, which is as many as one address can. Continue as one of the demo people, or start another tomorrow.`
    )
    expect(problem.retryAfterSeconds).toBeGreaterThan(0)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await usersNamedVisitor()).toBe(users)

    // Another address may, and so may this one the next day
    expect((await start({ from: '192.0.2.81' })).status).toBe(201)
    nextDay()
    expect((await start({ from })).status).toBe(201)
  })

  it('counts an IPv6 address by its first 64 bits, so moving inside the block starts no new count', async () => {
    const block = '2001:db8:aa:1'
    for (let i = 1; i <= VISITORS_PER_ADDRESS_PER_DAY; i += 1) {
      expect((await start({ from: `${block}::${i}` })).status).toBe(201)
    }
    const refused = await start({ from: `${block}:ffff:ffff:ffff:fffe` })
    expect(refused.status).toBe(429)
    expect((await problemOf(refused)).code).toBe('DEMO_VISITOR_LIMIT')
    // The next block is someone else
    expect((await start({ from: '2001:db8:aa:2::1' })).status).toBe(201)
  })

  it("is not there before the database is the demo's, which a visitor would keep from being set up", async () => {
    const unmarked = await createTestDb()
    const unmarkedAuth = createTestAuth(unmarked)
    await seedPersonas(unmarked.db, (db, input) =>
      provisionUser(unmarkedAuth.auth, db, input)
    )
    setRouteRuntime({
      ...runtime(),
      db: unmarked.db,
      auth: unmarkedAuth.adapter,
    })
    setDemoAuth(demoInstanceFor(unmarked))
    try {
      const response = await start()
      expect(response.status).toBe(503)
      const problem = await problemOf(response)
      expect(problem.code).toBe('SERVICE_UNAVAILABLE')
      expect(problem.detail).toBe(
        'The demo is being set up. Try again in a few minutes.'
      )
      expect(response.headers.get('set-cookie')).toBeNull()
      const [{ n }] = await unmarked.db
        .select({ n: count() })
        .from(authUser)
        .where(like(authUser.id, 'visitor_%'))
      expect(n).toBe(0)
    } finally {
      setRouteRuntime(runtime())
      setDemoAuth(demoInstanceFor(t))
      await unmarked.close()
    }
  })

  describe('refuses a request a browser sent from another site', () => {
    it.each([
      ['another site', { 'sec-fetch-site': 'cross-site' }],
      ['a sibling subdomain', { 'sec-fetch-site': 'same-site' }],
      [
        'another origin, by its Origin alone',
        { origin: 'https://elsewhere.example.org' },
      ],
      ['an opaque origin', { origin: 'null' }],
      [
        'a form on another site',
        {
          'sec-fetch-site': 'cross-site',
          'content-type': 'application/x-www-form-urlencoded',
        },
      ],
    ])('from %s', async (_, headers) => {
      const users = await usersNamedVisitor()
      const response = await start({ headers })
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('CROSS_SITE_REQUEST')
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(await usersNamedVisitor()).toBe(users)
    })

    it.each([
      ['the site itself', { 'sec-fetch-site': 'same-origin' }],
      ['the address bar', { 'sec-fetch-site': 'none' }],
      ['the site, by its Origin alone', { origin: TEST_ORIGIN }],
    ])('and takes one from %s', async (_, headers) => {
      expect((await start({ headers })).status).toBe(201)
    })

    it('and takes a request with neither header, as a script sends, which has no cookie to abuse', async () => {
      const response = await startDemoVisitor(
        new Request(`${TEST_ORIGIN}/api/demo/visitors`, {
          method: 'POST',
          headers: {
            'x-forwarded-for': '192.0.2.200',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: 'anything=1',
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(201)
    })
  })

  it(`takes ${VISITORS_PER_DAY} a day in all, and says so when that is reached`, async () => {
    // As if that many had started today
    const today = windowStart(clock, 86_400)
    await t.db
      .insert(rateLimitBuckets)
      .values({
        key: visitorCapKeys.all,
        windowStart: today,
        count: VISITORS_PER_DAY,
        expiresAt: new Date(today.getTime() + 86_400_000),
      })
      .onConflictDoUpdate({
        target: rateLimitBuckets.key,
        set: {
          windowStart: today,
          count: VISITORS_PER_DAY,
          expiresAt: new Date(today.getTime() + 86_400_000),
        },
      })
    const users = await usersNamedVisitor()
    const from = '192.0.2.90'

    const refused = await start({ from })
    expect(refused.status).toBe(429)
    const problem = await problemOf(refused)
    expect(problem.code).toBe('DEMO_VISITORS_FULL')
    expect(problem.detail).toBe(
      'The demo has taken as many new customers as it can today. Continue as one of the demo people, or start one tomorrow.'
    )
    expect(refused.headers.get('set-cookie')).toBeNull()
    expect(await usersNamedVisitor()).toBe(users)

    // The refusal counted for nothing, for the address or in all
    const counts = await t.db
      .select({ key: rateLimitBuckets.key, count: rateLimitBuckets.count })
      .from(rateLimitBuckets)
      .where(
        and(
          like(rateLimitBuckets.key, 'demo.visitors:%'),
          eq(rateLimitBuckets.windowStart, today)
        )
      )
    expect(counts).toEqual([
      { key: visitorCapKeys.all, count: VISITORS_PER_DAY },
    ])

    // The persona sign-in still works
    expect((await signIn('jordan', { from })).status).toBe(200)
  })
})

describe('the ways back into an account', () => {
  it('are not there in the demo, where nobody signs in with a password', async () => {
    for (const [route, path, body] of [
      [askForNewPassword, 'password-link', { email: 'jordan@example.org' }],
      [readPasswordLink, 'password-link/read', { token: 'any' }],
      [setNewPassword, 'password', { token: 'any', password: 'long enough' }],
      [signInWithBackupCode, 'backup-code', { code: 'ABCDE-12345' }],
    ] as const) {
      const response = await call(
        route as Handler,
        'POST',
        `/api/v1/recovery/${path}`,
        { body }
      )
      expect(response.status, path).toBe(404)
      expect(response.headers.get('set-cookie')).toBeNull()
    }
  })

  it('leave the second factor of a demo person as it is', async () => {
    const cookie = cookieOf(await signIn('jordan'))
    for (const [route, path, body] of [
      [renewBackupCodes, 'backup-codes', undefined],
      [startOtherAuthenticator, 'authenticator/other', undefined],
      [confirmAuthenticator, 'authenticator/confirm', { code: '123456' }],
    ] as const) {
      const response = await call(
        route as Handler,
        'POST',
        `/api/v1/me/${path}`,
        {
          cookie,
          body,
        }
      )
      expect(response.status, path).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'DEMO_PERSON_FIXED' })
    }
  })
})

describe('coming back to a customer this browser started', () => {
  /** A browser that started a customer, then went on as Riley. */
  async function leftForRiley() {
    clock = new Date(
      windowStart(clock, 86_400).getTime() + 86_400_000 + 3_600_000
    )
    const started = await callRoute('startDemoVisitor')
    expect(started.status).toBe(201)
    const theirs = cookieOf(started)
    const session = await testAuth.adapter.getSession(
      new Headers({ cookie: theirs })
    )
    const cookie = cookiesOf(await signIn('riley', { cookie: theirs }), theirs)
    return { cookie, id: session!.user.id, name: session!.user.name }
  }
  const comeBack = (visitor: string, options: CallOptions = {}) =>
    callRoute('continueAsDemoVisitor', { body: { visitor }, ...options })
  const userOf = async (cookie: string) =>
    (await testAuth.adapter.getSession(new Headers({ cookie })))?.user.id

  it('signs in as them, and ends the session before', async () => {
    const { cookie, id, name } = await leftForRiley()
    expect(await userOf(cookie)).toBe(byKey('riley').id)

    const response = await comeBack(id, { cookie })
    expect(response.status).toBe(200)
    expect(await response.clone().json()).toEqual({ name })
    expect(await userOf(cookiesOf(response, cookie))).toBe(id)
    expect(await userOf(cookie)).toBeUndefined()
  })

  it('works once they have an authenticator app, whose codes the server cannot make', async () => {
    const { cookie, id } = await leftForRiley()
    await t.db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id))
    expect((await comeBack(id, { cookie })).status).toBe(200)
  })

  it('refuses every other browser, whatever it knows about them', async () => {
    const { id } = await leftForRiley()
    const other = await leftForRiley()
    const journey = `${journeyCookieName()}=`
    for (const cookie of [
      undefined,
      other.cookie,
      // The id the server did not sign
      `${journey}${'a'.repeat(43)}.${'b'.repeat(43)}`,
      // What the database keeps of a journey is no cookie either
      `${journey}${(await t.db.select().from(demoJourneys))[0].journey}`,
    ]) {
      const response = await comeBack(id, { cookie })
      expect(response.status).toBe(404)
      expect((await problemOf(response)).detail).toBe(
        'This customer is not here any more. The demo starts fresh every night.'
      )
      expect(response.headers.get('set-cookie')).toBeNull()
    }
    expect(await sessionsOf(id)).toEqual([])
  })

  it('is no way in as anybody else, also for one with a record of theirs', async () => {
    const { cookie } = await leftForRiley()
    const world = await createTestCustomer(t, { userId: otherId() })
    const [{ journey }] = await t.db
      .select({ journey: demoJourneys.journey })
      .from(demoJourneys)
      .orderBy(desc(demoJourneys.createdAt))
      .limit(1)
    await t.db
      .insert(demoJourneys)
      .values({ recordType: 'customer', recordId: world.id, journey })
    for (const id of [world.userId, byKey('jordan').id]) {
      expect((await comeBack(id, { cookie })).status).toBe(404)
    }
  })

  it('has nobody to come back to after a reset, with the same cookie', async () => {
    const { cookie, id } = await leftForRiley()
    // tablesToEmpty (src/server/demo/reset.ts) has this table
    expect(tablesToEmpty()).toContain('demo_journeys')
    await t.db.delete(demoJourneys)
    expect((await comeBack(id, { cookie })).status).toBe(404)
  })

  it('is no new customer: it counts for nothing, and works past the limit of the day', async () => {
    const { cookie, id } = await leftForRiley()
    const from = '192.0.2.120'
    for (let i = 0; i < VISITORS_PER_ADDRESS_PER_DAY; i += 1) {
      expect((await comeBack(id, { cookie, from })).status).toBe(200)
    }
    for (let i = 0; i < VISITORS_PER_ADDRESS_PER_DAY; i += 1) {
      const started = await callRoute('startDemoVisitor', { from })
      expect(started.status).toBe(201)
    }
    expect((await callRoute('startDemoVisitor', { from })).status).toBe(429)
    expect((await comeBack(id, { cookie, from })).status).toBe(200)
  })

  it('lists them for that browser, newest first, and says which is a business', async () => {
    const { cookie, id, name } = await leftForRiley()
    const second = await callRoute('startDemoVisitor', { cookie })
    const later = await userOf(cookiesOf(second, cookie))
    await t.db
      .update(customers)
      .set({ kind: 'business' })
      .where(eq(customers.userId, id))
    const list = (value?: string) =>
      visitorsOf(t.db, {
        headers: new Headers(value ? { cookie: value } : {}),
      })
    expect(await list(cookie)).toEqual([
      { id: later, name: expect.any(String), isBusiness: false },
      { id, name, isBusiness: true },
    ])
    expect(await list()).toEqual([])
    demo.on = false
    expect(await list(cookie)).toEqual([])
  })

  it('refuses a request a browser sent from another site', async () => {
    const { cookie, id } = await leftForRiley()
    const response = await comeBack(id, {
      cookie,
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(response.status).toBe(403)
    expect(response.headers.get('set-cookie')).toBeNull()
  })
})

describe("a new customer's own authenticator app", () => {
  const startSetup = (cookie?: string, headers?: Record<string, string>) =>
    callRoute('startDemoAuthenticatorSetup', { cookie, headers })

  /** A new customer, signed in, in a day nobody has counted yet. */
  async function newCustomer() {
    clock = new Date(
      windowStart(clock, 86_400).getTime() + 86_400_000 + 3_600_000
    )
    const response = await callRoute('startDemoVisitor')
    expect(response.status).toBe(201)
    const cookie = cookieOf(response)
    const session = await testAuth.adapter.getSession(new Headers({ cookie }))
    return { cookie, userId: session!.user.id }
  }

  const factorOf = (userId: string) =>
    t.db.select().from(authTwoFactor).where(eq(authTwoFactor.userId, userId))

  it('starts a few times for one new customer, then refuses with its own code', async () => {
    const { cookie } = await newCustomer()
    const statuses: number[] = []
    for (let i = 0; i <= AUTHENTICATOR_SETUPS_PER_VISITOR; i += 1) {
      // Each from an address of its own, so only the visitor is counted
      const response = await startSetup(cookie, {
        'x-forwarded-for': `198.51.100.${100 + i}`,
      })
      statuses.push(response.status)
      if (response.status !== 200) {
        expect((await problemOf(response)).code).toBe(
          'DEMO_AUTHENTICATOR_SETUP_LIMIT'
        )
      }
    }
    expect(statuses).toEqual([
      ...Array<number>(AUTHENTICATOR_SETUPS_PER_VISITOR).fill(200),
      429,
    ])
  })

  it('is set up without a password the visitor never saw, confirmed from their own app, and then passes step-up', async () => {
    const { cookie, userId } = await newCustomer()

    const started = await startSetup(cookie)
    expect(started.status).toBe(200)
    const text = await rawText(started)
    const password = await visitorPassword(demoInstanceFor(t), userId)
    expect(text).not.toContain(password)
    const body = JSON.parse(text) as { uri: string; manualKey: string }
    expect(Object.keys(body).sort()).toEqual(['manualKey', 'uri'])
    expect(body.uri).toMatch(/^otpauth:\/\/totp\//)
    expect(body.manualKey).toBe(new URL(body.uri).searchParams.get('secret'))

    // The password is kept only as Better Auth's hash
    const [account] = await t.db
      .select({ password: authAccount.password })
      .from(authAccount)
      .where(eq(authAccount.userId, userId))
    expect(account.password).not.toBe(password)
    expect(account.password).not.toContain(password)

    // The visitor's own app, holding the key they were shown, and the
    // usual route that confirms the setup and hands out the backup codes
    const secret = decodeStoredSecret(`base32:${body.manualKey}`)
    const confirmed = await call(
      confirmAuthenticator as Handler,
      'POST',
      '/api/v1/me/authenticator/confirm',
      { cookie, body: { code: await totpCode(secret, totpStep(clock)) } }
    )
    expect(confirmed.status).toBe(200)
    expect(await confirmed.json()).toMatchObject({
      backupCodes: expect.objectContaining({ length: 10 }),
      nothingLeavesUntil: null,
    })
    const enrolled = cookie
    expect(
      (await testAuth.adapter.getSession(new Headers({ cookie: enrolled })))
        ?.user
    ).toMatchObject({ id: userId, twoFactorEnabled: true })

    // A step-up, with a code from that app
    clock = new Date(clock.getTime() + 30_000)
    const verified = await call(
      verifyStepUp as Handler,
      'POST',
      '/api/v1/step-up/verify',
      {
        cookie: enrolled,
        body: {
          scope: 'withdrawal:create',
          // The code is for one payment, which it has to name
          request: {
            body: { amount: '10.00', fundingSourceId: crypto.randomUUID() },
          },
          method: 'totp',
          code: await totpCode(secret, totpStep(clock)),
        },
      }
    )
    expect(verified.status).toBe(200)

    // And it is set up once
    const again = await startSetup(enrolled)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe(
      'DEMO_AUTHENTICATOR_SETUP_UNAVAILABLE'
    )
  })

  it.each(['sam', 'jordan'])(
    'refuses %s, one of the demo people, whose sign-in stays as it is',
    async (key) => {
      const cookie = cookieOf(await signIn(key))
      const before = await factorOf(byKey(key).id)
      const response = await startSetup(cookie)
      expect(response.status).toBe(403)
      const problem = await problemOf(response)
      expect(problem.code).toBe('DEMO_PERSON_FIXED')
      expect(problem.detail).toMatch(/start as a new customer/)
      expect(await factorOf(byKey(key).id)).toEqual(before)
    }
  )

  it('is not there for a user who did not start as a new customer', async () => {
    const user = await createTestUser(testAuth, t, { id: otherId() })
    const signedIn = await withDemoOff(() =>
      callAuth(testAuth, '/sign-in/email', {
        body: { email: user.email, password: user.password },
      })
    )
    const response = await startSetup(cookiesOf(signedIn))
    expect(response.status).toBe(404)
  })

  it('asks for a session', async () => {
    expect((await startSetup()).status).toBe(401)
  })

  it("is not there before the database is the demo's", async () => {
    const unmarked = await createTestDb()
    const unmarkedAuth = createTestAuth(unmarked)
    const user = await createTestUser(unmarkedAuth, unmarked)
    const signedIn = await withDemoOff(() =>
      callAuth(unmarkedAuth, '/sign-in/email', {
        body: { email: user.email, password: user.password },
      })
    )
    setRouteRuntime({
      ...runtime(),
      db: unmarked.db,
      auth: unmarkedAuth.adapter,
    })
    setDemoAuth(demoInstanceFor(unmarked))
    try {
      const response = await startSetup(cookiesOf(signedIn))
      expect(response.status).toBe(503)
      expect((await problemOf(response)).detail).toBe(
        'The demo is being set up. Try again in a few minutes.'
      )
    } finally {
      setRouteRuntime(runtime())
      setDemoAuth(demoInstanceFor(t))
      await unmarked.close()
    }
  })

  it.each([
    ['another site', { 'sec-fetch-site': 'cross-site' }],
    ['a sibling subdomain', { 'sec-fetch-site': 'same-site' }],
    [
      'another origin, by its Origin alone',
      { origin: 'https://elsewhere.example.org' },
    ],
    ['an opaque origin', { origin: 'null' }],
    [
      'a form on another site',
      {
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/x-www-form-urlencoded',
      },
    ],
  ])('refuses a request a browser sent from %s', async (_, headers) => {
    const { cookie, userId } = await newCustomer()
    const response = await startSetup(cookie, headers)
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('CROSS_SITE_REQUEST')
    expect(await factorOf(userId)).toEqual([])
  })

  it('takes one from the site itself', async () => {
    const { cookie } = await newCustomer()
    const response = await startSetup(cookie, {
      'sec-fetch-site': 'same-origin',
    })
    expect(response.status).toBe(200)
  })
})

describe("a step-up code, in a persona's shared sessions", () => {
  const verifyWith = (cookie: string, code: string) =>
    call(verifyStepUp as Handler, 'POST', '/api/v1/step-up/verify', {
      cookie,
      body: { scope: 'security:change', method: 'totp', code },
    })

  it("works once in each visitor session, so one visitor cannot spend another one's code", async () => {
    const riley = byKey('riley')
    const mine = cookieOf(await signIn('riley'))
    const theirs = cookieOf(await signIn('riley'))
    clock = new Date(clock.getTime() + 30_000)
    const code = await currentTotp(personaTotpSecret(riley), clock)

    // A script in one session spends the code first
    expect((await verifyWith(theirs, code)).status).toBe(200)
    // The other visitor can still use the code their dialog offers
    expect((await verifyWith(mine, code)).status).toBe(200)
    // And in one session a code still works once
    const again = await verifyWith(mine, code)
    expect(again.status).toBe(422)
    expect((await problemOf(again)).detail).toBe(
      'That code was already used. Wait for the next one.'
    )
  })

  it('still works once for a user who is not a persona, in any of their sessions', async () => {
    const totpSecret = `demo-test-${crypto.randomUUID()}`
    const user = await createTestUser(testAuth, t, {
      id: otherId(),
      totpSecret,
    })
    const one = await withDemoOff(() => signInThroughTheForm(testAuth, user))
    const two = await withDemoOff(() => signInThroughTheForm(testAuth, user))
    clock = new Date(clock.getTime() + 30_000)
    const code = await currentTotp(totpSecret, clock)
    expect((await verifyWith(one, code)).status).toBe(200)
    expect((await verifyWith(two, code)).status).toBe(422)
  })

  it('still works once for a persona outside demo mode', async () => {
    demo.on = false
    const riley = byKey('riley')
    const user = {
      email: riley.email,
      password: PERSONA_PASSWORD,
      totpSecret: personaTotpSecret(riley),
    }
    const one = await withDemoOff(() => signInThroughTheForm(testAuth, user))
    const two = await withDemoOff(() => signInThroughTheForm(testAuth, user))
    clock = new Date(clock.getTime() + 30_000)
    const code = await currentTotp(user.totpSecret, clock)
    expect((await verifyWith(one, code)).status).toBe(200)
    expect((await verifyWith(two, code)).status).toBe(422)
  })
})
