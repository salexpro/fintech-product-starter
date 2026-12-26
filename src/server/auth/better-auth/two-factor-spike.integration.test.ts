import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'
import { withTx } from '~server/db/client'
import { authSession, authUser } from '~server/db/schema'
import {
  callAuth,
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
// or wrong with no count of wrong tries and no memory of used codes. For
// one who is enrolling it finished the enrolment, and the app needs more
// to happen then: backup codes and an audit row, in one transaction. So the
// app refuses the endpoint inside a session (served-endpoints.ts), whoever
// calls, and confirms the enrolment itself (second-factor.ts).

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
  it('is refused, and the app finishes the enrolment itself', async () => {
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
    const code = await currentTotp(plain)
    const response = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code },
    })

    // The library would finish the enrolment here, with no backup codes and
    // no audit row, and put another session in place of this one
    expect(response.status).toBe(403)
    expect(setsSessionCookie(response)).toBe(false)
    expect((await sessionsOf(user.id)).map(({ id }) => id)).toEqual([before.id])

    const session = await testAuth.adapter.getSession(new Headers({ cookie }))
    const confirmed = await withTx(t.db, (tx) =>
      testAuth.adapter.recovery!.authenticator.confirm(
        tx,
        session!,
        code,
        new Date()
      )
    )
    expect(confirmed).toMatchObject({ ok: true, isReplacement: false })
    const enrolled = await testAuth.adapter.getSession(new Headers({ cookie }))
    expect(enrolled).toMatchObject({
      id: before.id,
      user: { id: user.id, twoFactorEnabled: true },
    })
  })
})
