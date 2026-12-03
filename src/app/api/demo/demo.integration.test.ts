import { eq, like } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import type { Problem } from '~lib/api/problem'
import { provisionUser } from '~server/auth/better-auth/provision'
import { seedPersonas } from '~server/db/seed'
import { authSession, rateLimitBuckets } from '~server/db/schema'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'
import { setDemoAuth } from '~server/demo/sign-in'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  cookiesOf,
  createTestAuth,
  currentTotp,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getMe } from '../v1/me/route'
import { POST as verifyStepUp } from '../v1/step-up/verify/route'
import { POST as signInAsPersona } from './sign-in/route'

// The demo's routes, called the way Next.js calls them, on a real
// database with the demo people seeded and real Better Auth sessions.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

type Handler = (request: Request, context: RouteContext) => Promise<Response>

let t: TestDb
let testAuth: TestAuth
let clock = new Date()

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  setDemoAuth(testAuth.auth)
  await seedPersonas(t.db, (db, input) =>
    provisionUser(testAuth.auth, db, input)
  )
})

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  demo.on = true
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

describe('outside demo mode', () => {
  it('signing in as a persona is not there, and counts nothing', async () => {
    demo.on = false
    const response = await signIn('jordan', { from: '198.51.100.7' })
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
    expect(response.headers.get('set-cookie')).toBeNull()

    // Not even a bad request gets further than that
    const bad = await call(signInAsPersona, 'POST', '/api/demo/sign-in', {
      body: { persona: 'nobody', password: 'x' },
      from: '198.51.100.7',
    })
    expect(bad.status).toBe(404)

    const counted = await t.db
      .select()
      .from(rateLimitBuckets)
      .where(like(rateLimitBuckets.key, '%198.51.100.7%'))
    expect(counted).toEqual([])
  })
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

  it('limits the rate per address', async () => {
    const from = '192.0.2.44'
    const statuses: number[] = []
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await signIn('avery', { from })).status)
    }
    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true)
    expect(statuses[10]).toBe(429)
    // Another address is not held back
    expect((await signIn('avery', { from: '192.0.2.45' })).status).toBe(200)
  })
})
