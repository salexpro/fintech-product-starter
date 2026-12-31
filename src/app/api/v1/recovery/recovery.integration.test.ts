import { and, eq, sql } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { retryWindowMs } from '~domain/outbox/backoff'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { siteConfig } from '~lib/site'
import { REQUEST_LOCK_WAIT_MS, withTx } from '~server/db/client'
import {
  accountRecoveries,
  auditLog,
  authBackupCode,
  authPasskey,
  authPasswordLink,
  authPasswordRequest,
  authSession,
  authTwoFactor,
  authVerification,
  outboxEvents,
  stepUpGrants,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { emailProvider, mailSandbox } from '~server/providers/email'
import { ProviderError } from '~server/providers/errors'
import { callAuth, currentTotp, sessionOf } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { untilSomeoneWaits } from '~test/support/frozen-flows'
import {
  answerOf,
  createRecoveryHarness,
  secretIn,
  type Account,
} from '~test/support/recovery'
import { softwarePasskey, type SoftwarePasskey } from '~test/support/webauthn'

import { POST as confirmApp } from '../me/authenticator/confirm/route'
import { POST as startOtherApp } from '../me/authenticator/other/route'
import { GET as getCodes, POST as renewCodes } from '../me/backup-codes/route'
import { POST as startPasskey } from '../me/passkeys/options/route'
import { POST as addPasskey } from '../me/passkeys/route'
import { POST as verifyStepUp } from '../step-up/verify/route'
import { POST as signInWithCode } from './backup-code/route'
import { POST as readLink } from './password-link/read/route'
import { POST as askForLink } from './password-link/route'
import { POST as setPassword } from './password/route'

// The ways back in, through the routes, the real identity provider and a real
// database. What they hold back of the money is in hold.integration.test.ts.

let t: TestDb
let app: ReturnType<typeof createRecoveryHarness>

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  app = createRecoveryHarness(t)
})
/** What a failed test may have left locked. */
const held: (() => void)[] = []
afterEach(() => {
  app.onTime()
  for (const letGo of held.splice(0)) letGo()
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const NEW_PASSWORD = 'another long password'

const makeCodes = (userId: string) =>
  withTx(t.db, (tx) =>
    app.testAuth.adapter.recovery!.backupCodes.make(tx, userId, app.now())
  )

/** A customer with an app and ten codes. */
async function withCodes() {
  const who = await app.account()
  return { ...who, codes: await makeCodes(who.id) }
}

/** The sign-in form with a backup code in place of the app's. */
async function enter(who: Account, code: string, cookie?: string) {
  const waiting = cookie ?? (await app.givePassword(who)).cookie
  return app.send(signInWithCode, { cookie: waiting, body: { code } })
}

const recoveriesOf = (userId: string) =>
  t.db
    .select()
    .from(accountRecoveries)
    .where(eq(accountRecoveries.userId, userId))
    .orderBy(accountRecoveries.at)

const auditOf = (
  userId: string,
  action: 'auth.account.recovered' | 'auth.recovery.failed'
) =>
  t.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, userId), eq(auditLog.action, action)))

const latestMail = (address: string) => mailSandbox()!.latestTo(address)

/** Asks for a link, lets the mail go out, and answers with its token. */
async function linkFor(who: Account) {
  const asked = await app.send(askForLink, { body: { email: who.email } })
  expect(asked.status).toBe(202)
  await app.work()
  const mail = await latestMail(who.email)
  const token = /\/new-password#(\S+)/.exec(mail!.text)?.[1]
  expect(token).toBeDefined()
  return token!
}

/** The row of a passkey that nobody can use here. */
const passkeyOf = (userId: string) => ({
  id: crypto.randomUUID(),
  userId,
  publicKey: 'cHVibGlj',
  credentialID: crypto.randomUUID(),
  counter: 0,
  deviceType: 'singleDevice',
  backedUp: false,
})

const totp = async (who: Account) => ({
  method: 'totp' as const,
  code: await currentTotp(who.totpSecret!),
})

describe('the codes', () => {
  it('come with the first app, once, and are kept as hashes', async () => {
    const who = await app.account({ totpSecret: null })
    const { cookie } = await app.givePassword(who)
    const started = await callAuth(app.testAuth, '/two-factor/enable', {
      cookie,
      body: { password: who.password },
    })
    const { totpURI, backupCodes } = (await started.json()) as {
      totpURI: string
      backupCodes: string[]
    }
    // The library would hand out some of its own, which open nothing here
    expect(backupCodes).toEqual([])
    const wrong = await app.send(confirmApp, {
      cookie,
      body: { code: '000000' },
    })
    expect(await answerOf(wrong)).toMatchObject({
      status: 422,
      code: 'RECOVERY_CODE_WRONG',
    })

    const [{ secret }] = await t.db
      .select({ secret: authTwoFactor.secret })
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, who.id))
    expect(totpURI).not.toContain(secret)
    const confirmed = await app.send(confirmApp, {
      cookie,
      body: { code: await currentTotp(secretIn(totpURI)) },
    })
    expect(confirmed.status).toBe(200)
    const body = (await confirmed.json()) as {
      backupCodes: string[]
      nothingLeavesUntil: string | null
    }
    expect(new Set(body.backupCodes).size).toBe(10)
    // Setting up the first app is no recovery
    expect(body.nothingLeavesUntil).toBeNull()
    expect(await recoveriesOf(who.id)).toEqual([])

    // Nobody can read them again: not in any table, and not from the API
    const dump = await everythingStored()
    for (const code of body.backupCodes) {
      expect(dump).not.toContain(code)
      expect(dump).not.toContain(code.replace('-', ''))
    }
    const left = await app.send(getCodes, { cookie })
    expect(await left.json()).toMatchObject({ backupCodes: { left: 10 } })

    // And one of them opens the account
    expect((await enter(who, body.backupCodes[3])).status).toBe(200)
  })

  it('are made anew with a fresh code only, and the old ones end', async () => {
    const who = await withCodes()
    const cookie = await app.signIn(who)
    const without = await app.send(renewCodes, { cookie })
    expect(await answerOf(without)).toMatchObject({
      status: 403,
      code: 'STEP_UP_REQUIRED',
      scope: 'backup_codes:renew',
    })

    const key = crypto.randomUUID()
    const made = await app.sendWithCode(renewCodes, { cookie, key })
    expect(made.status).toBe(201)
    const { backupCodes } = (await made.json()) as { backupCodes: string[] }
    expect(backupCodes).toHaveLength(10)
    // One code of the app is for one set, and the answer is kept nowhere
    const again = await app.send(renewCodes, { cookie })
    expect(again.status).toBe(403)
    const repeat = await app.send(renewCodes, { cookie, key })
    expect(await repeat.json()).toEqual({ backupCodes: null })

    // The owner hears of it, once, and nothing is held back
    await app.work()
    expect(await latestMail(who.email)).toMatchObject({
      subject: `New backup codes for ${siteConfig.brand}`,
    })
    const mails = (await mailSandbox()!.all()).filter(
      ({ to }) => to === who.email
    )
    expect(mails).toHaveLength(1)
    for (const code of backupCodes) expect(mails[0].text).not.toContain(code)
    expect(await recoveriesOf(who.id)).toEqual([])

    expect((await enter(who, who.codes[0])).status).toBe(422)
    expect((await enter(who, backupCodes[0])).status).toBe(200)
  })

  it('leave one set when two people ask at the same moment', async () => {
    const who = await app.account()
    await Promise.all([makeCodes(who.id), makeCodes(who.id), makeCodes(who.id)])
    const rows = await t.db
      .select()
      .from(authBackupCode)
      .where(eq(authBackupCode.userId, who.id))
    expect(rows).toHaveLength(10)
    expect(new Set(rows.map(({ salt }) => salt)).size).toBe(1)
  })
})

describe('a sign-in with a backup code', () => {
  it('ends every other session, holds the money and tells the owner', async () => {
    const who = await withCodes()
    const old = await app.signIn(who)
    const before = app.now()
    const response = await enter(who, who.codes[0].toLowerCase())
    expect(response.status).toBe(200)
    const body = (await response.json()) as { nothingLeavesUntil: string }
    expect(body).toMatchObject({ needsAuthenticator: true, backupCodesLeft: 9 })
    const cookie = app.cookieOf(response)
    expect(await app.isSignedIn(cookie)).toBe(true)
    expect(await app.isSignedIn(old)).toBe(false)

    const [recovery, ...more] = await recoveriesOf(who.id)
    expect(more).toEqual([])
    expect(recovery).toMatchObject({ kind: 'backup_code', email: who.email })
    expect(recovery.holdsUntil.getTime() - recovery.at.getTime()).toBe(
      24 * 3_600_000
    )
    expect(recovery.at.getTime()).toBeGreaterThanOrEqual(before.getTime())
    expect(body.nothingLeavesUntil).toBe(recovery.holdsUntil.toISOString())

    const { sessionId } = await sessionOf(app.testAuth, { cookie })
    expect(await auditOf(who.id, 'auth.account.recovered')).toMatchObject([
      {
        actorType: 'user',
        actorId: who.id,
        severity: 'high',
        after: {
          kind: 'backup_code',
          sessionId,
          sessionsEnded: 1,
          codesLeft: 9,
        },
      },
    ])
    await app.work()
    expect(await latestMail(who.email)).toMatchObject({
      subject: `Somebody signed in to ${siteConfig.brand} with a backup code`,
    })
  })

  it('waits for a payment that is being handed over, since the try is counted already', async () => {
    const who = await withCodes()
    let isHeld = () => {}
    const locked = new Promise<void>((resolve) => (isHeld = resolve))
    const handOver = withTx(t.db, async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM customers WHERE user_id = ${who.id} FOR UPDATE`
      )
      isHeld()
      await tx.execute(sql`SELECT pg_sleep(${REQUEST_LOCK_WAIT_MS / 1000 + 1})`)
    })
    await locked
    expect((await enter(who, who.codes[0])).status).toBe(200)
    await handOver
  })

  it('says the same to a used code, a wrong one and one of somebody else', async () => {
    const who = await withCodes()
    const other = await withCodes()
    expect((await enter(who, who.codes[0])).status).toBe(200)
    const answers = []
    for (const code of [who.codes[0], 'ABCDE-ABCDE', other.codes[0], 'hello']) {
      answers.push(await answerOf(await enter(who, code)))
    }
    expect(answers[0]).toMatchObject({
      status: 422,
      code: 'RECOVERY_CODE_WRONG',
    })
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(await auditOf(who.id, 'auth.recovery.failed')).toHaveLength(4)
    // Nothing of the other person was used up
    expect((await enter(other, other.codes[0])).status).toBe(200)
  })

  it('takes a code once, also when it comes twice at the same moment', async () => {
    const who = await withCodes()
    const cookies = await Promise.all(
      Array.from(
        { length: 6 },
        async () => (await app.givePassword(who)).cookie
      )
    )
    const answers = await Promise.all(
      cookies.map((cookie) => enter(who, who.codes[0], cookie))
    )
    const statuses = answers.map(({ status }) => status)
    expect(statuses.filter((status) => status === 200)).toHaveLength(1)
    const sessions = await t.db
      .select()
      .from(authSession)
      .where(eq(authSession.userId, who.id))
    expect(sessions).toHaveLength(1)
    expect(await recoveriesOf(who.id)).toHaveLength(1)
  })

  it('gives one session for one password, and spends one code', async () => {
    const who = await withCodes()
    const { cookie } = await app.givePassword(who)
    const answers = await Promise.all(
      who.codes.slice(0, 4).map((code) => enter(who, code, cookie))
    )
    const statuses = answers.map(({ status }) => status).sort()
    expect(statuses).toEqual([200, 401, 401, 401])
    const used = await t.db
      .select()
      .from(authBackupCode)
      .where(
        and(
          eq(authBackupCode.userId, who.id),
          sql`${authBackupCode.usedAt} is not null`
        )
      )
    expect(used).toHaveLength(1)
  })

  it('needs the password first, a moment ago', async () => {
    const who = await withCodes()
    const without = await app.send(signInWithCode, {
      body: { code: who.codes[0] },
    })
    expect(await answerOf(without)).toMatchObject({
      status: 401,
      code: 'SIGN_IN_AGAIN',
    })
    // A cookie nobody signed is as good as none
    const { cookie } = await app.givePassword(who)
    const forged = cookie.replace(/(two_factor=[^.%]+)[^;]*/, '$1.forged')
    expect((await enter(who, who.codes[0], forged)).status).toBe(401)

    app.pass(11)
    expect((await enter(who, who.codes[0], cookie)).status).toBe(401)
    app.pass(-11)
    expect((await enter(who, who.codes[0], cookie)).status).toBe(200)
  })

  it('is locked after ten wrong codes in a row, with the app and without', async () => {
    const who = await withCodes()
    // Three in the form of the app, and seven here: one count
    for (let index = 0; index < 3; index += 1) {
      const { cookie } = await app.givePassword(who)
      await callAuth(app.testAuth, '/two-factor/verify-totp', {
        cookie,
        body: { code: '000000' },
      })
    }
    for (let index = 0; index < 7; index += 1) {
      expect((await enter(who, 'ABCDE-ABCDE')).status).toBe(422)
    }
    expect(await answerOf(await enter(who, who.codes[0]))).toMatchObject({
      status: 429,
      code: 'SECOND_FACTOR_LOCKED',
    })
    const { cookie } = await app.givePassword(who)
    const withApp = await callAuth(app.testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: await currentTotp(who.totpSecret!) },
    })
    expect(withApp.status).toBe(429)
    // The form tells it from other refusals by this (better-auth-client.ts)
    expect(await withApp.json()).toMatchObject({
      code: 'ACCOUNT_TEMPORARILY_LOCKED',
    })

    app.pass(16)
    // The sign-in is a new one by the app's clock too
    await t.db.execute(
      sql`update auth_verification set expires_at = expires_at + interval '1 day'`
    )
    const { cookie: later } = await app.givePassword(who)
    await t.db.execute(
      sql`update auth_verification set expires_at = expires_at + interval '1 day'`
    )
    expect((await enter(who, who.codes[0], later)).status).toBe(200)
  })

  it('lets nobody in, and spends nothing, when the hold cannot be written', async () => {
    const who = await withCodes()
    const old = await app.signIn(who)
    const { cookie } = await app.givePassword(who)
    await t.db.execute(
      sql`alter table account_recoveries rename to account_recoveries_gone`
    )
    try {
      const failed = await enter(who, who.codes[0], cookie)
      expect(failed.status).toBe(500)
      expect(failed.headers.get('set-cookie')).toBeNull()
    } finally {
      await t.db.execute(
        sql`alter table account_recoveries_gone rename to account_recoveries`
      )
    }
    expect(await app.isSignedIn(old)).toBe(true)
    expect((await enter(who, who.codes[0])).status).toBe(200)
  })

  it('is no way to approve anything', async () => {
    const who = await withCodes()
    const cookie = app.cookieOf(await enter(who, who.codes[0]))
    for (const code of [who.codes[1], who.codes[1].replace('-', '')]) {
      const refused = await app.send(verifyStepUp, {
        cookie,
        body: { scope: 'security:change', method: 'totp', code },
      })
      expect(refused.status).toBe(422)
    }
    const asBackup = await app.send(verifyStepUp, {
      cookie,
      body: {
        scope: 'security:change',
        method: 'backup_code',
        code: who.codes[1],
      },
    })
    expect(asBackup.status).toBe(422)
    expect(
      await t.db
        .select()
        .from(stepUpGrants)
        .where(eq(stepUpGrants.userId, who.id))
    ).toEqual([])
    expect((await enter(who, who.codes[1])).status).toBe(200)
  })

  it('cannot be sent from another site', async () => {
    const who = await withCodes()
    const { cookie } = await app.givePassword(who)
    const response = await app.send(signInWithCode, {
      cookie,
      body: { code: who.codes[0] },
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(response.status).toBe(403)
  })
})

describe('the news about a recovery', () => {
  it('names after a new password what still opens the account', async () => {
    const mailAfter = async (who: Account) => {
      const token = await linkFor(who)
      const body = { token, password: NEW_PASSWORD, proof: await totp(who) }
      expect((await app.send(setPassword, { body })).status).toBe(200)
      await app.work()
      const mail = await latestMail(who.email)
      expect(mail!.subject).toBe(
        `Your ${siteConfig.brand} password was changed`
      )
      return mail!.text
    }
    const who = await withCodes()
    // Not the owner's: somebody was in the account
    await t.db.insert(authPasskey).values(passkeyOf(who.id))
    expect(await mailAfter(who)).toContain(
      'Your passkeys and backup codes still work'
    )
    // Nobody is told of codes they never had
    expect(await mailAfter(await app.account())).not.toContain('backup code')
  })

  it('is never dropped: a mail that is refused for good ends where staff see it', async () => {
    const who = await withCodes()
    emailProvider.override({
      async send() {
        throw new ProviderError({ code: 'EMAIL_HTTP_422', retryable: false })
      },
    })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const eventOf = async () => {
      const [recovery] = await recoveriesOf(who.id)
      const [event] = await t.db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, recovery.id))
      return event
    }
    try {
      expect((await enter(who, who.codes[0])).status).toBe(200)
      await app.work()
      const { id, status, lastError } = await eventOf()
      expect(status).toBe('pending')
      expect(lastError).toContain('EMAIL_HTTP_422')
      expect(lastError).not.toContain(who.email)
      // Up to its last attempt
      await t.db
        .update(outboxEvents)
        .set({ attempts: DEFAULT_MAX_ATTEMPTS - 1 })
        .where(eq(outboxEvents.id, id))
      await app.work({ isDue: true })
      expect((await eventOf()).status).toBe('dead')
    } finally {
      emailProvider.override(undefined)
      quiet.mockRestore()
    }
    expect(await latestMail(who.email)).toBeNull()
  })
})

describe('another authenticator app', () => {
  /** Signs in with a backup code and starts the setup of another app. */
  async function start(who: Account & { codes: string[] }) {
    const cookie = app.cookieOf(await enter(who, who.codes[0]))
    const started = await app.send(startOtherApp, { cookie })
    expect(started.status).toBe(200)
    const { uri } = (await started.json()) as { uri: string }
    return { cookie, secret: secretIn(uri), uri }
  }

  it('takes the place of the lost one, with everything on that phone', async () => {
    const who = await withCodes()
    await t.db.insert(authPasskey).values(passkeyOf(who.id))
    const { cookie, secret, uri } = await start(who)
    expect(new URL(uri).pathname).toBe(
      `/${encodeURIComponent(siteConfig.brand)}:${encodeURIComponent(who.email)}`
    )
    // Until the new one works, the old one does, with its codes and passkey
    const thief = await app.signIn(who)
    expect(await app.isSignedIn(thief)).toBe(true)

    app.pass(5)
    const confirmed = await app.send(confirmApp, {
      cookie,
      body: { code: await currentTotp(secret, app.now()) },
    })
    expect(confirmed.status).toBe(200)
    const body = (await confirmed.json()) as {
      backupCodes: string[]
      nothingLeavesUntil: string
    }
    // The day begins again
    const steps = await recoveriesOf(who.id)
    expect(steps.map(({ kind }) => kind)).toEqual([
      'backup_code',
      'new_authenticator',
    ])
    expect(body.nothingLeavesUntil).toBe(steps[1].holdsUntil.toISOString())
    expect(steps[1].holdsUntil.getTime()).toBeGreaterThan(
      steps[0].holdsUntil.getTime() + 4 * 60_000
    )
    app.pass(-5)

    expect(await app.isSignedIn(cookie)).toBe(true)
    expect(await app.isSignedIn(thief)).toBe(false)
    expect(
      await t.db
        .select()
        .from(authPasskey)
        .where(eq(authPasskey.userId, who.id))
    ).toEqual([])
    // The old app and the old codes open nothing
    const waiting = (await app.givePassword(who)).cookie
    const withOldApp = await callAuth(app.testAuth, '/two-factor/verify-totp', {
      cookie: waiting,
      body: { code: await currentTotp(who.totpSecret!) },
    })
    expect(withOldApp.status).toBe(401)
    expect((await enter(who, who.codes[5])).status).toBe(422)
    // The new ones do
    expect(
      await app.isSignedIn(await app.signIn({ ...who, totpSecret: secret }))
    ).toBe(true)
    expect((await enter(who, body.backupCodes[5])).status).toBe(200)
    await app.work()
    const mails = (await mailSandbox()!.all()).filter(
      ({ to }) => to === who.email
    )
    expect(mails.map(({ subject }) => subject)).toContain(
      `A new authenticator app for ${siteConfig.brand}`
    )
  })

  it('is for a session that began with a backup code, and once', async () => {
    const who = await withCodes()
    const usual = await app.signIn(who)
    expect(
      await answerOf(await app.send(startOtherApp, { cookie: usual }))
    ).toMatchObject({ status: 409, code: 'NOT_A_RECOVERED_SESSION' })
    expect(
      await answerOf(
        await app.send(confirmApp, {
          cookie: usual,
          body: { code: await currentTotp(who.totpSecret!) },
        })
      )
    ).toMatchObject({ status: 409, code: 'AUTHENTICATOR_ALREADY_ON' })

    const { cookie, secret } = await start(who)
    const confirm = async () =>
      app.send(confirmApp, {
        cookie,
        body: { code: await currentTotp(secret) },
      })
    expect((await confirm()).status).toBe(200)
    expect((await confirm()).status).toBe(409)
    expect((await app.send(startOtherApp, { cookie })).status).toBe(409)
  })

  it('is said to be on when its first answer got lost, and gets new codes', async () => {
    const who = await withCodes()
    const { cookie, secret } = await start(who)
    const confirm = async (code: string) =>
      answerOf(await app.send(confirmApp, { cookie, body: { code } }))
    // The app is on, and nobody saw the codes that came with this
    expect(await confirm(await currentTotp(secret))).toMatchObject({
      status: 200,
    })
    const again = await confirm(await currentTotp(secret))
    expect(again).toMatchObject({
      status: 409,
      code: 'AUTHENTICATOR_ALREADY_ON',
    })
    // It does not tell a right code from a wrong one
    expect(await confirm('000000')).toEqual(again)

    const verified = await app.send(verifyStepUp, {
      cookie,
      body: {
        scope: 'backup_codes:renew',
        method: 'totp',
        code: await currentTotp(secret),
      },
    })
    expect(verified.status).toBe(200)
    const made = await app.send(renewCodes, { cookie })
    expect(made.status).toBe(201)
    const { backupCodes } = (await made.json()) as { backupCodes: string[] }
    expect((await enter(who, backupCodes[0])).status).toBe(200)
  })

  it('is set up within the hour, or with another backup code', async () => {
    const who = await withCodes()
    const { cookie, secret } = await start(who)
    app.pass(61)
    const { status } = await app.send(startOtherApp, { cookie })
    expect(status).toBe(409)
    const code = await currentTotp(secret, app.now())
    // The old app is on, and not this one, so it is not said to be on
    expect(
      await answerOf(await app.send(confirmApp, { cookie, body: { code } }))
    ).toMatchObject({ status: 409, code: 'AUTHENTICATOR_SETUP_NOT_STARTED' })
    app.pass(-61)
    expect((await app.send(startOtherApp, { cookie })).status).toBe(200)
  })

  it('is not confirmed through the sign-in form of the library', async () => {
    const who = await withCodes()
    const { cookie, secret } = await start(who)
    for (const code of [await currentTotp(secret), '000000']) {
      const response = await callAuth(app.testAuth, '/two-factor/verify-totp', {
        cookie,
        body: { code },
      })
      expect(response.status).toBe(403)
    }
  })
})

describe('asking for a new password', () => {
  const ask = (email: string) => app.send(askForLink, { body: { email } })
  const nobody = () => `nobody-${crypto.randomUUID()}@example.org`

  /** Asks for an address, and says how its event is whenever it is asked. */
  async function follow(email: string) {
    await ask(email)
    const [{ id }] = await t.db
      .select({ id: authPasswordRequest.id })
      .from(authPasswordRequest)
      .where(eq(authPasswordRequest.email, email))
    return {
      id,
      async status() {
        const [event] = await t.db
          .select({ status: outboxEvents.status })
          .from(outboxEvents)
          .where(eq(outboxEvents.aggregateId, id))
        return event.status
      },
    }
  }

  it('answers the same whether there is an account or not', async () => {
    const who = await app.account()
    const [known, unknown] = [await ask(who.email), await ask(nobody())]
    const seen = async (response: Response) => ({
      status: response.status,
      body: await response.text(),
      headers: [...response.headers.keys()].sort(),
    })
    const one = await seen(known)
    expect(one).toMatchObject({ status: 202, body: '{}' })
    expect(await seen(unknown)).toEqual(one)
  })

  it('looks nobody up before it answers', async () => {
    const who = await app.account()
    // Whoever reads the people now waits for as long as this is open
    const answers = await withTx(t.db, async (tx) => {
      await tx.execute(
        sql`lock table auth_user, auth_account, auth_two_factor, customers in access exclusive mode`
      )
      return Promise.race([
        Promise.all([ask(who.email), ask(nobody())]),
        new Promise<null>((resolve) => setTimeout(resolve, 3_000, null)),
      ])
    })
    expect(answers?.map(({ status }) => status)).toEqual([202, 202])
  })

  it('takes a similar time for both', async () => {
    const who = await app.account()
    const times = { known: [] as number[], unknown: [] as number[] }
    for (let round = 0; round < 40; round += 1) {
      for (const kind of ['known', 'unknown'] as const) {
        const email = kind === 'known' ? who.email : nobody()
        const from = performance.now()
        await ask(email)
        times[kind].push(performance.now() - from)
      }
    }
    const median = (all: number[]) => all.sort((a, b) => a - b)[20]
    const ratio = median(times.known) / median(times.unknown)
    expect(ratio).toBeGreaterThan(0.5)
    expect(ratio).toBeLessThan(2)
    await app.work()
  })

  it('sends a link to a person who is there, and keeps nothing of who is not', async () => {
    const who = await app.account()
    const stranger = nobody()
    await ask(stranger)
    const token = await linkFor(who)
    expect(await latestMail(stranger)).toBeNull()
    expect(await t.db.select().from(authPasswordRequest)).toEqual([])

    const [link] = await t.db
      .select()
      .from(authPasswordLink)
      .where(eq(authPasswordLink.userId, who.id))
    expect(link.tokenHash).toBe(
      createHash('sha256').update(token).digest('hex')
    )
    // What the mock was given is the mail itself. Nowhere else is the token,
    // or the address of somebody who has no account
    const dump = await everythingStored(['mock_provider_records'])
    expect(dump).not.toContain(token)
    expect(dump).not.toContain(stranger)
    const events = await t.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(eq(outboxEvents.type, 'recovery.password_asked'))
    expect(
      events.every(({ payload }) => JSON.stringify(payload) === '{}')
    ).toBe(true)
  })

  it('takes the address in any case', async () => {
    const who = await app.account()
    await ask(` ${who.email.toUpperCase()} `)
    await app.work()
    expect(await latestMail(who.email)).not.toBeNull()
  })

  const mailsTo = async (who: Account) =>
    (await mailSandbox()!.all()).filter(({ to }) => to === who.email).length

  it('fills nobody’s inbox, and leaves nobody without a link that works', async () => {
    const who = await app.account()
    // A stranger can do this, who knows the address and nothing else
    for (let index = 0; index < 6; index += 1) await ask(who.email)
    await app.work()
    expect(await mailsTo(who)).toBe(3)

    // The three work no more, and the owner is sent one again
    app.pass(21)
    await ask(who.email)
    await app.work({ isDue: true })
    expect(await mailsTo(who)).toBe(4)
  })

  it('gives three links at most, also to many workers at once', async () => {
    const who = await app.account()
    const { password } = app.testAuth.adapter.recovery!
    // Everybody may count, and nobody may write a link before all are there
    const letWrite = await holding('auth_password_link', 'share')
    const making = Promise.all(
      Array.from({ length: 8 }, () =>
        withTx(t.db, (tx) =>
          password.makeLink(
            tx,
            { userId: who.id, requestId: crypto.randomUUID() },
            app.now()
          )
        )
      )
    )
    await untilSomeoneWaits(t, 8)
    await letWrite()
    const links = await making
    expect(links.filter((link) => link !== null)).toHaveLength(3)
  })

  it('gives no new link for more guesses', async () => {
    const who = await app.account()
    for (let index = 0; index < 3; index += 1) {
      const token = await linkFor(who)
      // One wrong code is enough, whether the link still works or not
      for (let round = 0; round < (index === 0 ? 1 : 5); round += 1) {
        const body = {
          token,
          password: NEW_PASSWORD,
          proof: { method: 'totp', code: '000000' },
        }
        expect((await app.send(setPassword, { body })).status).toBe(422)
      }
    }
    for (const minutes of [0, 21, 38]) {
      app.pass(minutes)
      await ask(who.email)
      await app.work({ isDue: true })
      expect(await mailsTo(who)).toBe(3)
    }
    app.pass(2)
    await ask(who.email)
    await app.work({ isDue: true })
    expect(await mailsTo(who)).toBe(4)
  })

  it('sends it again when the mail service was down or did not answer, and holds no money back', async () => {
    const who = await app.account()
    const given: { id: string; text: string }[] = []
    let answers = ['down', 'silent', 'ok']
    emailProvider.override({
      async send(message) {
        const answer = answers.shift() ?? 'ok'
        if (answer === 'down') {
          throw new ProviderError({
            code: 'PROVIDER_UNAVAILABLE',
            retryable: true,
          })
        }
        given.push(message)
        // Taken, and nobody here heard so
        if (answer === 'silent') throw new Error('socket hang up')
      },
    })
    try {
      await ask(who.email)
      const first = await app.work()
      // The lane of the money has nothing to do with it
      expect(first.outbox.retried).toBe(0)
      await app.work({ isDue: true })
      await app.work({ isDue: true })
    } finally {
      emailProvider.override(undefined)
      answers = []
    }
    expect(given).toHaveLength(2)
    expect(new Set(given.map(({ id }) => id)).size).toBe(2)
    // Whichever of the two mails the person opens, its link works
    for (const { text } of given) {
      const token = /#(\S+)/.exec(text)![1]
      const read = await app.send(readLink, { body: { token } })
      expect(read.status).toBe(200)
    }
    // And three tries of one request are not three requests
    await linkFor(who)
  })

  it.each([
    ['all the waits', retryWindowMs(DEFAULT_MAX_ATTEMPTS).longestMs],
    // A try also waits for the next run: with one every 15 minutes, 33 tries
    // take eight hours, and the request has run out long before
    ['eight hours of tries, a quarter of an hour apart', 8 * 60 * 60_000],
  ])(
    'ends where staff see it when the mail service stays down, after %s',
    async (_, passedMs) => {
      const who = await app.account()
      emailProvider.override({
        async send() {
          throw new ProviderError({ code: 'EMAIL_HTTP_401', retryable: true })
        },
      })
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const request = await follow(who.email)
        await app.work()
        expect(await request.status()).toBe('pending')
        // Its last attempt
        app.pass(passedMs / 60_000)
        await t.db
          .update(outboxEvents)
          .set({ attempts: DEFAULT_MAX_ATTEMPTS - 1 })
          .where(eq(outboxEvents.aggregateId, request.id))
        await app.work({ isDue: true })
        expect(await request.status()).toBe('dead')
      } finally {
        emailProvider.override(undefined)
        quiet.mockRestore()
      }
    }
  )

  it('is over at the next try for an address nobody has, whatever stopped the first', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lost = vi
      .spyOn(app.testAuth.adapter.recovery!.password, 'whoAsked')
      .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'))
    try {
      const request = await follow(nobody())
      await app.work()
      expect(await request.status()).toBe('pending')
      app.pass(10)
      await app.work({ isDue: true })
      expect(await request.status()).toBe('done')
    } finally {
      lost.mockRestore()
      quiet.mockRestore()
    }
  })

  it('gives up on a mail that will never go', async () => {
    const who = await app.account()
    emailProvider.override({
      async send() {
        throw new ProviderError({ code: 'ADDRESS_REFUSED', retryable: false })
      },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await ask(who.email)
      await app.work()
      expect(warn.mock.calls.join()).toContain('ADDRESS_REFUSED')
      expect(warn.mock.calls.join()).not.toContain(who.email)
    } finally {
      emailProvider.override(undefined)
      warn.mockRestore()
    }
    const [event] = await t.db
      .select({ status: outboxEvents.status })
      .from(outboxEvents)
      .where(eq(outboxEvents.type, 'recovery.password_asked'))
      .orderBy(sql`${outboxEvents.id} desc`)
      .limit(1)
    expect(event.status).toBe('done')
  })
})

describe('a new password', () => {
  const set = (
    token: string,
    proof?: { method: 'totp' | 'backup_code'; code: string },
    password = NEW_PASSWORD
  ) => app.send(setPassword, { body: { token, password, proof } })

  const canSignIn = async (who: Account, password: string) =>
    (await app.givePassword({ ...who, password })).status === 200

  it('counts with the link and a code of the app, and ends everything from before', async () => {
    const who = await app.account()
    const old = await app.signIn(who)
    // A sign-in with the old password that waits for its code, and a browser
    // that the library was once told to trust for a month
    const { cookie: waiting } = await app.givePassword(who)
    const token = await linkFor(who)
    expect(
      await (await app.send(readLink, { body: { token } })).json()
    ).toEqual({ needsCode: true })

    const response = await set(token, await totp(who))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ needsAuthenticator: false })
    const cookie = app.cookieOf(response)
    expect(await app.isSignedIn(cookie)).toBe(true)
    expect(await app.isSignedIn(old)).toBe(false)
    expect(await canSignIn(who, who.password)).toBe(false)
    expect(await canSignIn(who, NEW_PASSWORD)).toBe(true)
    const late = await callAuth(app.testAuth, '/two-factor/verify-totp', {
      cookie: waiting,
      body: (await totp(who)) && { code: (await totp(who)).code },
    })
    expect(late.status).toBe(401)

    expect(await recoveriesOf(who.id)).toMatchObject([{ kind: 'new_password' }])
    expect(await auditOf(who.id, 'auth.account.recovered')).toMatchObject([
      { after: { kind: 'new_password', provenBy: 'totp', sessionsEnded: 1 } },
    ])
    await app.work()
    expect(await latestMail(who.email)).toMatchObject({
      subject: `Your ${siteConfig.brand} password was changed`,
    })
    // The app of this person was not lost, so it stays, and no other can be
    // set up without a code of it
    expect((await app.send(startOtherApp, { cookie })).status).toBe(409)
  })

  it('does not count with the link alone where there is a second factor', async () => {
    const who = await app.account()
    const token = await linkFor(who)
    expect(await answerOf(await set(token))).toMatchObject({
      status: 422,
      code: 'RECOVERY_CODE_REQUIRED',
    })
    expect(await canSignIn(who, NEW_PASSWORD)).toBe(false)
    expect(await recoveriesOf(who.id)).toEqual([])
    // Nothing was used up by it
    expect((await set(token, await totp(who))).status).toBe(200)
  })

  it('takes the link alone for a person who has no second factor', async () => {
    const who = await app.account({ totpSecret: null })
    const token = await linkFor(who)
    expect((await latestMail(who.email))!.text).not.toContain('backup code')
    expect(
      await (await app.send(readLink, { body: { token } })).json()
    ).toEqual({ needsCode: false })
    expect((await set(token)).status).toBe(200)
    expect(await recoveriesOf(who.id)).toHaveLength(1)
  })

  it('works with a backup code, which leads to another app', async () => {
    const who = await withCodes()
    const token = await linkFor(who)
    const response = await set(token, {
      method: 'backup_code',
      code: who.codes[2],
    })
    expect(await response.json()).toMatchObject({
      needsAuthenticator: true,
      backupCodesLeft: 9,
    })
    const cookie = app.cookieOf(response)
    expect((await app.send(startOtherApp, { cookie })).status).toBe(200)
    expect(
      (await enter({ ...who, password: NEW_PASSWORD }, who.codes[2])).status
    ).toBe(422)
  })

  it('takes a link once, also when it comes twice at the same moment', async () => {
    const who = await app.account()
    const token = await linkFor(who)
    const proof = await totp(who)
    const answers = await Promise.all(
      ['one long password', 'two long passwords', 'three long passwords'].map(
        (password) => set(token, proof, password)
      )
    )
    const statuses = answers.map(({ status }) => status).sort()
    expect(statuses).toEqual([200, 410, 410])
    expect(await recoveriesOf(who.id)).toHaveLength(1)
    expect(await answerOf(await set(token, proof))).toMatchObject({
      status: 410,
      code: 'PASSWORD_LINK_NOT_GOOD',
    })
  })

  it('says the same to a link that is used, too old, cut short or made up', async () => {
    const who = await app.account()
    const used = await linkFor(who)
    expect((await set(used, await totp(who))).status).toBe(200)
    const old = await linkFor(who)
    app.pass(20)
    const answers = [await answerOf(await set(old, await totp(who)))]
    expect((await app.send(readLink, { body: { token: old } })).status).toBe(
      410
    )
    app.pass(-20)
    for (const token of [used, old.slice(0, -1), 'made-up']) {
      answers.push(await answerOf(await set(token, await totp(who))))
      answers.push(
        await answerOf(await app.send(readLink, { body: { token } }))
      )
    }
    expect(answers[0]).toMatchObject({ status: 410 })
    for (const answer of answers) expect(answer).toEqual(answers[0])
    // A minute before the end it still works
    app.pass(19)
    const code = await currentTotp(who.totpSecret!, app.now())
    expect((await set(old, { method: 'totp', code })).status).toBe(200)
  })

  it('ends every other link once the password was changed', async () => {
    const who = await app.account()
    const [first, second] = [await linkFor(who), await linkFor(who)]
    expect(first).not.toBe(second)
    expect((await set(first, await totp(who))).status).toBe(200)
    expect((await set(second, await totp(who))).status).toBe(410)
    expect(await canSignIn(who, NEW_PASSWORD)).toBe(true)
  })

  it('takes the link of a person with their own second factor only', async () => {
    const [who, thief] = [await withCodes(), await withCodes()]
    const token = await linkFor(who)
    const ownCookie = await app.signIn(thief)
    for (const proof of [
      await totp(thief),
      { method: 'backup_code' as const, code: thief.codes[0] },
    ]) {
      const refused = await app.send(setPassword, {
        cookie: ownCookie,
        body: { token, password: NEW_PASSWORD, proof },
      })
      expect(refused.status).toBe(422)
    }
    expect(await canSignIn(who, NEW_PASSWORD)).toBe(false)
    expect(await canSignIn(thief, NEW_PASSWORD)).toBe(false)
    expect(await auditOf(who.id, 'auth.recovery.failed')).toHaveLength(2)
    // Their own code was not used up on somebody else's account
    expect((await enter(thief, thief.codes[0])).status).toBe(200)
  })

  it('ends a lock that somebody with the password holds the owner out with', async () => {
    const who = await withCodes()
    // One right password, and made-up codes until no code gets in
    const { cookie } = await app.givePassword(who)
    for (let index = 0; index < 10; index += 1) {
      expect((await enter(who, 'ABCDE-ABCDE', cookie)).status).toBe(422)
    }
    expect((await enter(who, who.codes[0])).status).toBe(429)

    const token = await linkFor(who)
    expect((await set(token, await totp(who))).status).toBe(200)
    // The sign-in takes codes again, and the old password is worth nothing
    const now = { ...who, password: NEW_PASSWORD }
    expect((await enter(now, who.codes[0])).status).toBe(200)
  })

  it('has a count of its own, so wrong codes here lock no sign-in', async () => {
    const who = await app.account()
    for (const token of [await linkFor(who), await linkFor(who)]) {
      for (let index = 0; index < 5; index += 1) {
        const wrong = await set(token, { method: 'totp', code: '000000' })
        expect(wrong.status).toBe(422)
      }
    }
    expect(await app.isSignedIn(await app.signIn(who))).toBe(true)
  })

  it('ends the link after five wrong codes', async () => {
    const who = await app.account()
    const token = await linkFor(who)
    for (let index = 0; index < 5; index += 1) {
      const wrong = await set(token, { method: 'totp', code: '000000' })
      expect(wrong.status).toBe(422)
    }
    expect((await set(token, await totp(who))).status).toBe(410)
    expect(await canSignIn(who, NEW_PASSWORD)).toBe(false)
  })

  it('has to be long enough, and nothing is used up before it is', async () => {
    const who = await app.account()
    const token = await linkFor(who)
    const short = await set(token, await totp(who), 'too short')
    expect(await answerOf(short)).toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'password', message: 'Use at least 12 characters' }],
    })
    expect((await set(token, await totp(who))).status).toBe(200)
  })
})

describe('a browser that would not be asked for a code', () => {
  it('cannot be made, and one from before ends with a recovery', async () => {
    const who = await app.account()
    const { cookie } = await app.givePassword(who)
    const trusting = await callAuth(app.testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: (await totp(who)).code, trustDevice: true },
    })
    expect(trusting.status).toBe(400)

    // As the library made it before the app refused it
    const identifier = `trust-device-${crypto.randomUUID()}`
    await t.db.insert(authVerification).values({
      id: crypto.randomUUID(),
      identifier,
      value: who.id,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    })
    const token = await linkFor(who)
    expect(
      (
        await app.send(setPassword, {
          body: { token, password: NEW_PASSWORD, proof: await totp(who) },
        })
      ).status
    ).toBe(200)
    expect(
      await t.db
        .select()
        .from(authVerification)
        .where(eq(authVerification.identifier, identifier))
    ).toEqual([])
  })
})

describe('a sign-in with the old password, while a new one is being set', () => {
  /**
   * Runs `meanwhile` while the recovery holds the person, has ended every
   * session and is about to commit.
   */
  const during = (
    recovery: () => Promise<Response>,
    meanwhile: () => Promise<Response>
  ) =>
    whileItStands(recovery, 'insert into "account_recoveries"', {
      do: meanwhile,
      until: 'insert into "auth_session"',
    })

  it('leaves nobody signed in who was on the way', async () => {
    const who = await app.account({ totpSecret: null })
    const token = await linkFor(who)
    const [back, late] = await during(
      () => app.send(setPassword, { body: { token, password: NEW_PASSWORD } }),
      () =>
        callAuth(app.testAuth, '/sign-in/email', {
          body: { email: who.email, password: who.password },
        })
    )
    expect(back.status).toBe(200)
    expect(late.status).toBe(401)
    expect(await late.json()).toMatchObject({ code: 'SIGN_IN_AGAIN' })
    const sessions = await t.db
      .select()
      .from(authSession)
      .where(eq(authSession.userId, who.id))
    const { sessionId } = await sessionOf(app.testAuth, {
      cookie: app.cookieOf(back),
    })
    expect(sessions.map(({ id }) => id)).toEqual([sessionId])
  })

  it('leaves no sign-in that only waits for its code either', async () => {
    const who = await app.account()
    const token = await linkFor(who)
    const [back, late] = await during(
      async () =>
        app.send(setPassword, {
          body: { token, password: NEW_PASSWORD, proof: await totp(who) },
        }),
      () =>
        callAuth(app.testAuth, '/sign-in/email', {
          body: { email: who.email, password: who.password },
        })
    )
    expect(back.status).toBe(200)
    expect(late.status).toBe(401)
    expect(
      await t.db
        .select()
        .from(authVerification)
        .where(eq(authVerification.value, who.id))
    ).toEqual([])
    // The next one with the new password is as good as any
    expect(
      (await app.givePassword({ ...who, password: NEW_PASSWORD })).status
    ).toBe(200)
  })

  /** The row of a recovery that a test writes by itself. */
  const recoveryOf = (who: Account) => ({
    userId: who.id,
    kind: 'new_password' as const,
    email: who.email,
    at: app.now(),
    holdsUntil: new Date(app.now().getTime() + 1_000),
  })

  it('leaves none that waits either when its session had been let through', async () => {
    const who = await app.account()
    const { recovery } = app.testAuth.adapter
    // The old password is right, and its session is about to be written
    const letWrite = await holding('auth_session', 'share')
    const entering = callAuth(app.testAuth, '/sign-in/email', {
      body: { email: who.email, password: who.password },
    })
    await isBlocked('insert into "auth_session"')
    // It is written, and stands before it looks for a recovery
    const letLook = await holding('account_recoveries', 'access exclusive')
    await letWrite()
    await isBlocked('from "account_recoveries"')
    await withTx(t.db, async (tx) => {
      // One that has ended all there was, and that nobody can see yet. So
      // the look finds nothing, and the plugin writes its row after all
      await recovery!.lock(tx, who.id)
      await letLook()
      // The last look waits for whoever holds the person
      await isBlocked('for key share')
      await tx.insert(accountRecoveries).values(recoveryOf(who))
    })
    const late = await entering
    expect(late.status).toBe(401)
    expect(await late.json()).toMatchObject({ code: 'SIGN_IN_AGAIN' })
    expect(
      await t.db
        .select()
        .from(authVerification)
        .where(eq(authVerification.value, who.id))
    ).toEqual([])
  })

  it('leaves nobody signed in who gave the code of the lost app', async () => {
    const who = await app.account()
    const { cookie } = await app.givePassword(who)
    const { code } = await totp(who)
    const { recovery } = app.testAuth.adapter
    let entering: Promise<Response>
    await withTx(t.db, async (tx) => {
      await recovery!.lock(tx, who.id)
      // The waiting sign-in is used up, and its session waits to be written
      entering = callAuth(app.testAuth, '/two-factor/verify-totp', {
        cookie,
        body: { code },
      })
      await isBlocked('insert into "auth_session"')
      await tx.insert(accountRecoveries).values(recoveryOf(who))
    })
    const late = await entering!
    expect(late.status).toBe(401)
    expect(await app.isSignedIn(app.cookieOf(late))).toBe(false)
    expect(
      await t.db
        .select()
        .from(authSession)
        .where(eq(authSession.userId, who.id))
    ).toEqual([])
    // Somebody else's recovery is no reason to send anybody away
    const other = await withCodes()
    expect(await app.isSignedIn(await app.signIn(other))).toBe(true)
  })
})

describe('a request of a session that a recovery ends meanwhile', () => {
  /** What somebody can leave in an account that outlives their session. */
  const requests = [
    {
      name: 'the first code of an app',
      totpSecret: null,
      waitsFor: 'from "customers"',
      async prepare(who: Account, cookie: string) {
        const started = await callAuth(app.testAuth, '/two-factor/enable', {
          cookie,
          body: { password: who.password },
        })
        const { totpURI } = (await started.json()) as { totpURI: string }
        const code = await currentTotp(secretIn(totpURI))
        return () => app.send(confirmApp, { cookie, body: { code } })
      },
    },
    {
      name: 'new backup codes',
      waitsFor: 'from "auth_user"',
      async prepare(_: Account, cookie: string) {
        return () => app.sendWithCode(renewCodes, { cookie })
      },
    },
    {
      name: 'a passkey',
      waitsFor: 'from "auth_user"',
      async prepare(_: Account, cookie: string) {
        const started = await app.sendWithCode(startPasskey, { cookie })
        const { challengeId, options } = (await started.json()) as {
          challengeId: string
          options: Parameters<SoftwarePasskey['create']>[0]
        }
        const response = softwarePasskey().create(options)
        return () =>
          app.send(addPasskey, { cookie, body: { challengeId, response } })
      },
    },
  ]

  /** What lets this person in, but for the password. */
  async function waysIn(who: Account) {
    const user = await app.testAuth.adapter.users.find(t.db, who.id)
    const passkeys = await t.db
      .select({ id: authPasskey.id })
      .from(authPasskey)
      .where(eq(authPasskey.userId, who.id))
    const codes = await t.db
      .select({ hash: authBackupCode.hash })
      .from(authBackupCode)
      .where(eq(authBackupCode.userId, who.id))
      .orderBy(authBackupCode.hash)
    return { hasApp: user?.twoFactorEnabled, passkeys, codes }
  }

  it.each(requests)('leaves nothing: $name', async (request) => {
    const { totpSecret, waitsFor, prepare } = request
    const who = await app.account({ totpSecret })
    if (who.totpSecret) await makeCodes(who.id)
    const cookie = await app.signIn(who)
    const late = await prepare(who, cookie)
    const before = await waysIn(who)
    const body = {
      token: await linkFor(who),
      password: NEW_PASSWORD,
      proof: who.totpSecret ? await totp(who) : undefined,
    }
    // The request has read its session, and waits for the person
    const [back, answer] = await whileItStands(
      () => app.send(setPassword, { body }),
      'update "auth_account"',
      { do: late, until: waitsFor }
    )
    expect(back.status).toBe(200)
    expect(await answerOf(answer)).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    })
    expect(await waysIn(who)).toEqual(before)
  })
})

describe('two ways back in at the same moment', () => {
  const ways = [
    {
      name: 'another backup code',
      changes: {},
      async prepare(who: Account & { codes: string[] }) {
        const { cookie } = await app.givePassword(who)
        return () => enter(who, who.codes[1], cookie)
      },
    },
    {
      name: 'a link with a code of the app',
      changes: { password: NEW_PASSWORD },
      async prepare(who: Account) {
        const token = await linkFor(who)
        const body = { token, password: NEW_PASSWORD, proof: await totp(who) }
        return () => app.send(setPassword, { body })
      },
    },
  ]

  it.each(ways)('do not wait for each other: $name', async (way) => {
    const who = await withCodes()
    const begin = await way.prepare(who)
    const { cookie } = await app.givePassword(who)
    // The first has found its code right, and is about to end every sign-in
    // that waits. The second counts its try, and has to wait for it there
    const [first, second] = await inTime(
      whileItStands(begin, 'delete from "auth_session"', {
        do: () => enter(who, who.codes[0], cookie),
        until: 'update "auth_two_factor"',
      })
    )
    expect(first.status).toBe(200)
    expect(await answerOf(second)).toMatchObject({
      status: 401,
      code: 'SIGN_IN_AGAIN',
    })
    // The code that came too late is as good as before
    const now = { ...who, ...way.changes }
    expect((await enter(now, who.codes[0])).status).toBe(200)
  })

  /** What comes of it, or a failure when nothing has moved for a while. */
  async function inTime<T>(work: Promise<T>): Promise<T> {
    const done = await Promise.race([
      work.then((value) => ({ value })),
      new Promise<null>((resolve) => setTimeout(resolve, 5_000, null)),
    ])
    if (done) return done.value
    // They would keep the test database from closing
    await t.db.execute(
      sql`select pg_terminate_backend(pid) from pg_stat_activity
           where datname = current_database() and pid <> pg_backend_pid()
             and state <> 'idle'`
    )
    throw new Error('They wait for each other')
  }
})

/**
 * Lets a recovery run until it wants to write like this, and keeps it there,
 * holding the person. Does the other thing until that one waits as well, and
 * then lets both go on.
 */
async function whileItStands(
  recovery: () => Promise<Response>,
  at: `${'insert into' | 'update' | 'delete from'} "${string}"`,
  meanwhile: { do: () => Promise<Response>; until: string }
): Promise<[Response, Response]> {
  const table = /"(\w+)"/.exec(at)![1]
  let both: Promise<[Response, Response]>
  await withTx(t.db, async (tx) => {
    // Lets everybody read, and nobody write
    await tx.execute(sql`lock table ${sql.identifier(table)} in share mode`)
    const first = recovery()
    await isBlocked(at)
    const second = meanwhile.do()
    await isBlocked(meanwhile.until)
    both = Promise.all([first, second])
  })
  return both!
}

/** Locks a table, and answers with what lets it go again. */
async function holding(
  table: string,
  mode: 'share' | 'access exclusive'
): Promise<() => Promise<void>> {
  let letGo = () => {}
  const gate = new Promise<void>((resolve) => (letGo = resolve))
  held.push(() => letGo())
  let done: Promise<void>
  await new Promise<void>((isHeld, isRefused) => {
    done = withTx(t.db, async (tx) => {
      await tx.execute(
        sql`lock table ${sql.identifier(table)} in ${sql.raw(mode)} mode`
      )
      isHeld()
      await gate
    })
    done.catch(isRefused)
  })
  return () => {
    letGo()
    return done
  }
}

/** Resolves once a statement like this waits for a lock. */
async function isBlocked(what: string): Promise<void> {
  for (let round = 0; round < 200; round += 1) {
    const { rows } = await t.db.execute(
      sql`select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
             and query like ${`%${what}%`}`
    )
    if (rows.length > 0) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Nothing waited: ${what}`)
}

/** Every row of every table, as text. For what must be nowhere. */
async function everythingStored(except: string[] = []): Promise<string> {
  const { rows } = await t.db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables
         where table_schema = 'public' and table_type = 'BASE TABLE'`
  )
  const texts: string[] = []
  for (const { name } of rows) {
    if (except.includes(name)) continue
    const { rows: all } = await t.db.execute<{ row: string }>(
      sql`select x::text as row from ${sql.identifier(name)} x`
    )
    texts.push(...all.map(({ row }) => row))
  }
  return texts.join('\n')
}
