import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'
import { authSession, authUser } from '~server/db/schema'
import {
  callAuth,
  cookiesOf,
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

// The spike behind docs/adr/0008: what does Better Auth's
// /two-factor/verify-totp do when the caller already has a session, and
// can step-up use it as a plain "is this code right" check?
//
// It cannot. For a user with a confirmed authenticator it answered right
// or wrong with no count of wrong tries and no memory of used codes. The
// app now refuses that caller (served-endpoints.ts and its test), so
// what is left to pin here is the one in-session use the app keeps:
// confirming enrolment. If an upgrade changes it, read the ADR again
// before changing the test.

let t: TestDb
let testAuth: TestAuth

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
})

afterAll(() => t.close())

const sessionsOf = (userId: string) =>
  t.db
    .select({ id: authSession.id, token: authSession.token })
    .from(authSession)
    .where(eq(authSession.userId, userId))

const setsSessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) =>
      SESSION_COOKIE_NAMES.some((name) => cookie.startsWith(`${name}=`))
    )

describe('verify-totp inside a session, for a user who is enrolling', () => {
  it('finishes the enrolment and replaces the session', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)
    const [before] = await sessionsOf(user.id)

    const enable = await callAuth(testAuth, '/two-factor/enable', {
      cookie,
      body: { password: user.password },
    })
    expect(enable.status).toBe(200)
    const { totpURI } = (await enable.json()) as { totpURI: string }
    const secret = new URL(totpURI).searchParams.get('secret')
    expect(secret).toBeTruthy()

    // Not enrolled until a code is confirmed
    const [pending] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, user.id))
    expect(pending.twoFactorEnabled).toBe(false)

    // The URI carries the secret in base32. The stored secret is the
    // text it encodes, which is what the code is made from.
    const { base32 } = await import('@better-auth/utils/base32')
    const plain = new TextDecoder().decode(base32.decode(secret!))
    const response = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: await currentTotp(plain) },
    })

    expect(response.status).toBe(200)
    expect(setsSessionCookie(response)).toBe(true)
    const after = await sessionsOf(user.id)
    expect(after).toHaveLength(1)
    expect(after[0].id).not.toBe(before.id)

    const [enrolled] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, user.id))
    expect(enrolled.twoFactorEnabled).toBe(true)

    // The old cookie is dead, the new one works
    expect(
      await testAuth.adapter.getSession(new Headers({ cookie }))
    ).toBeNull()
    const fresh = await testAuth.adapter.getSession(
      new Headers({ cookie: cookiesOf(response, cookie) })
    )
    expect(fresh?.user).toMatchObject({ id: user.id, twoFactorEnabled: true })
  })
})
