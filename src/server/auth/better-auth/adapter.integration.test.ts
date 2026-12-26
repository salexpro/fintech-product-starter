import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'
import { authRateLimit, authTwoFactor, authUser } from '~server/db/schema'
import { describeAuthAdapter } from '~test/contracts/auth-adapter'
import {
  callAuth,
  cookiesOf,
  createTestAuth,
  createTestUser,
  currentTotp,
  sessionHeaders,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { provisionUser } from './provision'

let t: TestDb
let testAuth: TestAuth

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
})

afterAll(() => t.close())

describeAuthAdapter('better-auth', () => {
  const secrets = new Map<string, string>()
  const users = new Map<
    string,
    { email: string; password: string; totpSecret?: string }
  >()

  return {
    adapter: testAuth.adapter,
    db: t.db,
    async signIn({ secondFactor, userId }) {
      let user = userId ? users.get(userId) : undefined
      let id = userId
      if (!user) {
        const totpSecret = secondFactor
          ? `contract-${crypto.randomUUID()}`
          : undefined
        const created = await createTestUser(testAuth, t, { totpSecret })
        user = created
        id = created.id
        users.set(created.id, created)
        if (totpSecret) secrets.set(created.id, totpSecret)
      }
      const cookie = await signIn(testAuth, user)
      return {
        userId: id!,
        headers: sessionHeaders(cookie),
        validProof: async (now) => ({
          method: 'totp',
          code: await currentTotp(secrets.get(id!) ?? 'no-secret', now),
        }),
        wrongProof: { method: 'totp', code: '000000' },
      }
    },
  }
})

const contextOf = (headers: Headers) => ({
  db: t.db,
  headers,
  now: new Date(),
  url: `${TEST_ORIGIN}/api/v1/step-up/verify`,
  scope: 'security:change' as const,
  requestDigest: null,
})

describe('the Better Auth adapter', () => {
  it('does not count an enrolment that was never confirmed', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)
    const enable = await callAuth(testAuth, '/two-factor/enable', {
      cookie,
      body: { password: user.password },
    })
    expect(enable.status).toBe(200)

    const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
    expect(await testAuth.adapter.stepUp.methods(session!)).toEqual([])
    expect(
      await testAuth.adapter.stepUp.verify(
        session!,
        { method: 'totp', code: '123456' },
        contextOf(sessionHeaders(cookie))
      )
    ).toEqual({ ok: false, reason: 'not_enrolled' })

    // And the check did not finish the enrolment on the side
    const [row] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, user.id))
    expect(row.twoFactorEnabled).toBe(false)
  })

  it('refuses a proof of a kind it does not check', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'kind' })
    const headers = sessionHeaders(await signIn(testAuth, user))
    const session = await testAuth.adapter.getSession(headers)
    expect(
      await testAuth.adapter.stepUp.verify(
        session!,
        { method: 'provider' },
        contextOf(headers)
      )
    ).toEqual({ ok: false, reason: 'method_not_supported' })
  })

  it('names the session cookie the way the proxy looks for it', async () => {
    const user = await createTestUser(testAuth, t)
    const response = await callAuth(testAuth, '/sign-in/email', {
      body: { email: user.email, password: user.password },
    })
    const names = response.headers
      .getSetCookie()
      .map((cookie) => cookie.split('=')[0])
    expect(
      names.some((name) => SESSION_COOKIE_NAMES.includes(name as never))
    ).toBe(true)
  })

  it('refuses a wrong password and an unknown email the same way', async () => {
    const user = await createTestUser(testAuth, t)
    const wrongPassword = await callAuth(testAuth, '/sign-in/email', {
      body: { email: user.email, password: 'not-the-password' },
    })
    const unknownEmail = await callAuth(testAuth, '/sign-in/email', {
      body: { email: 'nobody@example.org', password: user.password },
    })
    expect(wrongPassword.status).toBe(401)
    expect(unknownEmail.status).toBe(401)
    expect(await wrongPassword.json()).toEqual(await unknownEmail.json())
  })

  it('asks a user with an authenticator for the code before giving a session', async () => {
    const user = await createTestUser(testAuth, t, { totpSecret: 'two-step' })
    const first = await callAuth(testAuth, '/sign-in/email', {
      body: { email: user.email, password: user.password },
    })
    expect(await first.json()).toMatchObject({ twoFactorRedirect: true })
    // No session yet: the cookies so far do not sign anyone in
    expect(
      await testAuth.adapter.getSession(sessionHeaders(cookiesOf(first)))
    ).toBeNull()
  })

  it('refuses a request that carries the session from another origin', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)

    const forged = await callAuth(testAuth, '/sign-out', {
      cookie,
      body: {},
      headers: { origin: 'https://attacker.example.org' },
    })

    expect(forged.status).toBe(403)
    expect(
      await testAuth.adapter.getSession(sessionHeaders(cookie))
    ).not.toBeNull()
  })
})

describe('a local address other than the site URL', () => {
  const otherPort = 'http://localhost:3111'

  it('is refused by default', async () => {
    const user = await createTestUser(testAuth, t)
    const response = await callAuth(testAuth, '/sign-in/email', {
      sentTo: otherPort,
      body: { email: user.email, password: user.password },
    })
    expect(response.status).toBe(403)
  })

  it('can sign in when local origins are trusted, as in development', async () => {
    const local = createTestAuth(t, { trustLocalOrigin: true })
    const user = await createTestUser(local, t)
    const response = await callAuth(local, '/sign-in/email', {
      sentTo: otherPort,
      body: { email: user.email, password: user.password },
    })
    expect(response.status).toBe(200)
  })

  it('still refuses another origin when local origins are trusted', async () => {
    const local = createTestAuth(t, { trustLocalOrigin: true })
    const user = await createTestUser(local, t)
    const body = { email: user.email, password: user.password }

    // Another site
    const remote = await callAuth(local, '/sign-in/email', {
      sentTo: otherPort,
      body,
      headers: { origin: 'https://attacker.example.org' },
    })
    expect(remote.status).toBe(403)

    // Another app on this machine
    const neighbour = await callAuth(local, '/sign-in/email', {
      sentTo: otherPort,
      body,
      headers: { origin: 'http://localhost:4000' },
    })
    expect(neighbour.status).toBe(403)
  })
})

describe('sign-up', () => {
  it('is refused while it is turned off', async () => {
    const response = await callAuth(testAuth, '/sign-up/email', {
      body: {
        email: 'new@example.org',
        password: 'test-only-test-only',
        name: 'New',
      },
    })
    expect(response.ok).toBe(false)
    const rows = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.email, 'new@example.org'))
    expect(rows).toHaveLength(0)
  })

  it('works when it is turned on', async () => {
    const open = createTestAuth(t, { signUpEnabled: true })
    const response = await callAuth(open, '/sign-up/email', {
      body: {
        email: 'welcome@example.org',
        password: 'test-only-test-only',
        name: 'Welcome',
      },
    })
    expect(response.status).toBe(200)
  })
})

describe('rate limits on the auth endpoints', () => {
  it('counts requests in Postgres and answers 429 past the limit', async () => {
    const limited = createTestAuth(t, { rateLimit: true })
    const user = await createTestUser(limited, t)
    const attempt = () =>
      callAuth(limited, '/sign-in/email', {
        body: { email: user.email, password: 'not-the-password' },
        headers: { 'x-forwarded-for': '203.0.113.7' },
      })

    const statuses: number[] = []
    for (let i = 0; i < 6; i += 1) statuses.push((await attempt()).status)

    expect(statuses[0]).toBe(401)
    expect(statuses.at(-1)).toBe(429)
    const rows = await t.db.select().from(authRateLimit)
    expect(rows.length).toBeGreaterThan(0)
  })
})

describe('provisionUser', () => {
  it('writes nothing new when it runs again with the same input', async () => {
    const input = {
      id: 'provision_same',
      email: 'provision.same@example.org',
      name: 'Same',
      password: 'test-only-test-only',
      totpSecret: 'provision-same-secret',
    }
    await provisionUser(testAuth.auth, t.db, input)
    const [before] = await t.db
      .select()
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, input.id))

    const again = await provisionUser(testAuth.auth, t.db, input)

    const [after] = await t.db
      .select()
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, input.id))
    expect(after.secret).toBe(before.secret)
    expect(again).toMatchObject({ id: input.id, twoFactorEnabled: true })
    // Still signs in, second factor included
    expect(await signIn(testAuth, input)).toContain('session_token')
  })

  it('brings a changed password and secret in line', async () => {
    const input = {
      id: 'provision_change',
      email: 'provision.change@example.org',
      name: 'Change',
      password: 'test-only-test-only',
      totpSecret: 'first-secret',
    }
    await provisionUser(testAuth.auth, t.db, input)
    const changed = {
      ...input,
      password: 'changed-test-only',
      totpSecret: 'second-secret',
    }
    await provisionUser(testAuth.auth, t.db, changed)

    await expect(signIn(testAuth, input)).rejects.toThrow()
    expect(await signIn(testAuth, changed)).toContain('session_token')
  })

  it('leaves the second factor alone when no secret is given', async () => {
    const input = {
      id: 'provision_keep',
      email: 'provision.keep@example.org',
      name: 'Keep',
      password: 'test-only-test-only',
    }
    await provisionUser(testAuth.auth, t.db, { ...input, totpSecret: 'kept' })
    const user = await provisionUser(testAuth.auth, t.db, input)
    expect(user.twoFactorEnabled).toBe(true)
  })
})
