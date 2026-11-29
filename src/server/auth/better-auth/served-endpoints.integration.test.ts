import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { authSession, authTwoFactor } from '~server/db/schema'
import {
  callAuth,
  createTestAuth,
  createTestUser,
  currentTotp,
  sessionHeaders,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { AUTH_BASE_PATH } from './auth'
import { SERVED_ENDPOINTS, SIGN_UP_ENDPOINT } from './served-endpoints'

let t: TestDb
let testAuth: TestAuth

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
})

afterAll(() => t.close())

/** Every endpoint Better Auth registered, as "METHOD /path". */
function registeredEndpoints(auth: TestAuth['auth']): string[] {
  const endpoints = new Set<string>()
  for (const endpoint of Object.values(auth.api) as unknown[]) {
    const { path, options } = endpoint as {
      path?: unknown
      options?: { method?: string | string[] }
    }
    if (typeof path !== 'string' || !options?.method) continue
    for (const method of [options.method].flat()) {
      if (method === 'GET' || method === 'POST') {
        endpoints.add(`${method} ${path}`)
      }
    }
  }
  return [...endpoints].sort()
}

/** Sends a request to a registered endpoint, with a session. */
function request(endpoint: string, cookie: string, body: unknown = {}) {
  const [method, path] = endpoint.split(' ')
  // A value in place of each path parameter
  const url = `${TEST_ORIGIN}${AUTH_BASE_PATH}${path.replace(/:\w+/g, 'x')}`
  const headers = sessionHeaders(cookie)
  if (method === 'POST') headers.set('content-type', 'application/json')
  return testAuth.auth.handler(
    new Request(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    })
  )
}

const sessionCount = async (userId: string) =>
  (await t.db.select().from(authSession).where(eq(authSession.userId, userId)))
    .length

describe('the closed list of endpoints', () => {
  it('answers 404 for every endpoint Better Auth has that is not on it', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'closed-a' })
    const cookie = await signIn(testAuth, user)

    const registered = registeredEndpoints(testAuth.auth)
    const unlisted = registered.filter(
      (endpoint) => !SERVED_ENDPOINTS.includes(endpoint)
    )

    // The check means something only if the endpoints it is about are
    // really there
    expect(unlisted).toEqual(
      expect.arrayContaining([
        'POST /revoke-other-sessions',
        'POST /revoke-sessions',
        'POST /revoke-session',
        'GET /list-sessions',
        'POST /change-password',
        'POST /update-user',
        'POST /two-factor/get-totp-uri',
        'POST /two-factor/disable',
        'POST /two-factor/generate-backup-codes',
        SIGN_UP_ENDPOINT,
      ])
    )

    for (const endpoint of unlisted) {
      const response = await request(endpoint, cookie, {
        password: user.password,
      })
      expect(response.status, endpoint).toBe(404)
    }
  })

  it('lists only endpoints that exist', () => {
    const registered = registeredEndpoints(testAuth.auth)
    for (const endpoint of [...SERVED_ENDPOINTS, SIGN_UP_ENDPOINT]) {
      expect(registered, endpoint).toContain(endpoint)
    }
  })

  it('still serves what is on it', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)

    const response = await request('GET /get-session', cookie)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { id: user.id } })
  })

  it('serves sign-up only while sign-up is on', async () => {
    const open = createTestAuth(t, { signUpEnabled: true })
    const body = {
      email: 'closed-list@example.org',
      password: 'test-only-test-only',
      name: 'New',
    }

    const closed = await callAuth(testAuth, '/sign-up/email', { body })
    const allowed = await callAuth(open, '/sign-up/email', { body })

    expect(closed.status).toBe(404)
    expect(allowed.status).toBe(200)
  })
})

describe('ways around step-up that the list closes', () => {
  it('cannot end the other sessions without the step-up route', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)
    await signIn(testAuth, user)
    expect(await sessionCount(user.id)).toBe(2)

    for (const path of ['/revoke-other-sessions', '/revoke-sessions']) {
      const response = await callAuth(testAuth, path, { cookie, body: {} })
      expect(response.status, path).toBe(404)
    }

    expect(await sessionCount(user.id)).toBe(2)
  })

  it('cannot read the authenticator secret back, or turn the factor off', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'closed-b' })
    const cookie = await signIn(testAuth, user)
    const body = { password: user.password }

    const uri = await callAuth(testAuth, '/two-factor/get-totp-uri', {
      cookie,
      body,
    })
    const disable = await callAuth(testAuth, '/two-factor/disable', {
      cookie,
      body,
    })

    expect(uri.status).toBe(404)
    expect(await uri.text()).not.toContain('otpauth')
    expect(disable.status).toBe(404)
    const [factor] = await t.db
      .select()
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, user.id))
    expect(factor.verified).toBe(true)
  })
})

describe('verify-totp inside the session of an enrolled user', () => {
  it('is refused, with the same answer for a right and a wrong code', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'closed-c' })
    const cookie = await signIn(testAuth, user)

    const right = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: await currentTotp('closed-c') },
    })
    const wrong = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: '000000' },
    })

    expect(right.status).toBe(403)
    expect(wrong.status).toBe(403)
    expect(await right.json()).toEqual(await wrong.json())
  })

  it('leaves the session as it was', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'closed-d' })
    const cookie = await signIn(testAuth, user)

    await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: await currentTotp('closed-d') },
    })

    expect(await sessionCount(user.id)).toBe(1)
    expect(
      await testAuth.adapter.getSession(sessionHeaders(cookie))
    ).not.toBeNull()
  })
})
