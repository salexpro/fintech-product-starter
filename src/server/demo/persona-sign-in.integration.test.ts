import { eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { createBetterAuth } from '~server/auth/better-auth/auth'
import { provisionUser } from '~server/auth/better-auth/provision'
import { authTwoFactor } from '~server/db/schema'
import { seedPersonas } from '~server/db/seed'
import {
  callAuth,
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PERSONA_PASSWORD, personaTotpSecret } from './credentials'

// In demo mode nobody signs in with a password over HTTP: the demo
// people are entered from the demo page, which signs them in through
// the server API, and a visitor never sees theirs. The password form's
// endpoint, and the start of enrolment, are not served there. A
// persona's second factor never locks: a lock would keep every visitor
// out.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

let t: TestDb
let testAuth: TestAuth

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  await seedPersonas(t.db, (db, input) =>
    provisionUser(testAuth.auth, db, input)
  )
})

afterAll(() => t.close())

beforeEach(() => {
  demo.on = true
})

const jordan = PERSONAS.find((persona) => persona.key === 'jordan')!

const signInOverHttp = (email: string, password = PERSONA_PASSWORD) =>
  callAuth(testAuth, '/sign-in/email', { body: { email, password } })

describe('signing in with a password in demo mode', () => {
  it.each(PERSONAS.map((persona) => [persona.key, persona.email]))(
    'is not served for %s, and sets no cookie',
    async (_, email) => {
      const response = await signInOverHttp(email)
      expect(response.status).toBe(404)
      expect(response.headers.getSetCookie()).toEqual([])
    }
  )

  it('is not served for anyone else either', async () => {
    demo.on = false
    const user = await createTestUser(testAuth, t)
    demo.on = true
    const response = await signInOverHttp(user.email, user.password)
    expect(response.status).toBe(404)
  })

  it('does not start an enrolment over HTTP', async () => {
    demo.on = false
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)
    demo.on = true
    const response = await callAuth(testAuth, '/two-factor/enable', {
      cookie,
      body: { password: user.password },
    })
    expect(response.status).toBe(404)
  })

  it('lets the demo page sign a persona in through the server API', async () => {
    const result = await testAuth.auth.api.signInEmail({
      body: { email: jordan.email, password: PERSONA_PASSWORD },
      headers: new Headers(),
    })
    expect(result).toMatchObject({ twoFactorRedirect: true })
  })

  it('is as before outside demo mode', async () => {
    demo.on = false
    const response = await signInOverHttp(jordan.email)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true })
  })
})

describe("a persona's second factor", () => {
  /** As if someone had typed ten wrong codes for Jordan. */
  const lock = () =>
    t.db
      .update(authTwoFactor)
      .set({
        failedVerificationCount: 10,
        lockedUntil: new Date(Date.now() + 15 * 60_000),
      })
      .where(eq(authTwoFactor.userId, jordan.id))

  /** Signs in as Jordan through the server API, both steps. */
  async function signInAsJordan(auth: ReturnType<typeof createBetterAuth>) {
    const first = await auth.api.signInEmail({
      body: { email: jordan.email, password: PERSONA_PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    })
    const cookie = first.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .filter((pair) => !pair.endsWith('='))
      .join('; ')
    return auth.api.verifyTOTP({
      body: { code: await currentTotp(personaTotpSecret(jordan)) },
      headers: new Headers({ cookie }),
    })
  }

  const instance = (secondFactorLockout: boolean) =>
    createBetterAuth({
      db: t.db,
      secret: TEST_AUTH_SECRET,
      baseUrl: TEST_ORIGIN,
      signUpEnabled: false,
      rateLimit: false,
      log: false,
      secondFactorLockout,
    })

  it('never locks with the lockout off, as in demo mode', async () => {
    await lock()
    await expect(signInAsJordan(instance(false))).resolves.toMatchObject({
      token: expect.any(String),
    })
  })

  it('locks with it on, as anywhere else', async () => {
    await lock()
    await expect(signInAsJordan(instance(true))).rejects.toMatchObject({
      statusCode: 429,
    })
  })
})
