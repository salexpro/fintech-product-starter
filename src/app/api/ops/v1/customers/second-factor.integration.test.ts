import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Role } from '~domain/authz/roles'
import type { components } from '~lib/api/schema.gen'
import { siteConfig } from '~lib/site'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import {
  accountRecoveries,
  approvalRequests,
  auditLog,
  authBackupCode,
  authPasskey,
  authSession,
  authTwoFactor,
  customers,
} from '~server/db/schema'
import type { Route } from '~test/support/route-caller'
import { setRouteRuntime } from '~server/http/runtime'
import { mailSandbox } from '~server/providers/email'
import { recordRecovery } from '~server/recovery/record'
import { callAuth, currentTotp, sessionOf } from '~test/setup/test-auth'
import { fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { giveGrant } from '~test/setup/test-step-up'
import {
  answerOf,
  createRecoveryHarness,
  secretIn,
  type Account,
} from '~test/support/recovery'

import { POST as confirmApp } from '../../../v1/me/authenticator/confirm/route'
import { POST as signInWithCode } from '../../../v1/recovery/backup-code/route'
import { POST as withdraw } from '../../../v1/withdrawals/route'
import { POST as approve } from '../approvals/[approvalId]/approve/route'
import { POST as freeze } from './[customerId]/freeze/route'
import { GET as getCustomer } from './[customerId]/route'
import { POST as remove } from './[customerId]/second-factor/remove/route'
import { POST as searchCustomers } from './search/route'
import { POST as rejectHold } from '../holds/[holdId]/reject/route'

// Staff taking a second factor away, for somebody who has neither the phone
// nor a backup code: with two people, and never for less.

type OpsCustomer = components['schemas']['OpsCustomer']

let t: TestDb
let app: ReturnType<typeof createRecoveryHarness>
let admin: Staff
let reviewer: Staff
let enforcement: 'on' | 'off' = 'on'

interface Staff {
  id: string
  cookie: string
}

async function staff(role: Role): Promise<Staff> {
  const who = await app.account()
  await withTx(t.db, (tx) =>
    setRoles(tx, {
      userId: who.id,
      roles: ['customer', role],
      grantedBy: 'test',
    })
  )
  return { id: who.id, cookie: await app.signIn(who) }
}

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // An amount is not what decides this, so the setting for amounts is off
  app = createRecoveryHarness(t, {
    secondApprovalFrom: null,
    get stepUpEnforcement() {
      return enforcement
    },
  })
  admin = await staff('ops_admin')
  reviewer = await staff('ops_reviewer')
})
afterEach(() => app.onTime())
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const codesFor = (who: Account) =>
  withTx(t.db, (tx) =>
    app.testAuth.adapter.recovery!.backupCodes.make(tx, who.id, app.now())
  )

/** Sends a request of the console with a code given for this very request. */
async function withCode(
  route: Route,
  scope:
    'ops:second-factor:remove' | 'ops:approval:decide' | 'ops:customer:freeze',
  who: Staff,
  request: { params: Record<string, string>; body: Record<string, unknown> }
) {
  await giveGrant(t.db, {
    ...(await sessionOf(app.testAuth, who)),
    now: app.now(),
    scope,
    request,
  })
  return app.send(route, { cookie: who.cookie, ...request })
}

const ask = async (who: Staff, customer: Account, expectedVersion?: number) => {
  const [{ version }] = await t.db
    .select({ version: customers.version })
    .from(customers)
    .where(eq(customers.id, customer.customerId))
  return withCode(remove, 'ops:second-factor:remove', who, {
    params: { customerId: customer.customerId },
    body: {
      expectedVersion: expectedVersion ?? version,
      checked: 'DOCUMENT_ON_VIDEO',
    },
  })
}

const agree = async (who: Staff, approvalId: string) => {
  const [{ version }] = await t.db
    .select({ version: approvalRequests.version })
    .from(approvalRequests)
    .where(eq(approvalRequests.id, approvalId))
  return withCode(approve, 'ops:approval:decide', who, {
    params: { approvalId },
    body: { expectedVersion: version },
  })
}

const pageOf = async (who: Staff, customer: Account) => {
  const response = await app.send(getCustomer, {
    cookie: who.cookie,
    params: { customerId: customer.customerId },
  })
  return (await response.json()) as OpsCustomer
}

const factorsOf = async (userId: string) => ({
  apps: (
    await t.db
      .select()
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, userId))
  ).length,
  codes: (
    await t.db
      .select()
      .from(authBackupCode)
      .where(eq(authBackupCode.userId, userId))
  ).length,
  passkeys: (
    await t.db.select().from(authPasskey).where(eq(authPasskey.userId, userId))
  ).length,
})

describe('a member of staff who got back into their own account', () => {
  it('changes nothing for a day, and can look and freeze an account', async () => {
    const who = await app.account()
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: who.id, roles: ['ops_admin'], grantedBy: 'test' })
    )
    const [code] = await codesFor(who)
    const { cookie: waiting } = await app.givePassword(who)
    const back = await app.send(signInWithCode, {
      cookie: waiting,
      body: { code },
    })
    const morgan = { id: who.id, cookie: app.cookieOf(back) }
    const jordan = await app.account()

    const refusal = {
      status: 403,
      code: 'RECOVERY_HOLD',
      detail: expect.stringContaining('You got back into your account'),
    }
    // With a good code, and while codes are switched off
    expect(await answerOf(await ask(morgan, jordan))).toMatchObject(refusal)
    enforcement = 'off'
    try {
      expect(await answerOf(await ask(morgan, jordan))).toMatchObject(refusal)
    } finally {
      enforcement = 'on'
    }
    // Nor what takes no code, before anybody looks whether there is such a hold
    const rejecting = await app.send(rejectHold, {
      cookie: morgan.cookie,
      params: { holdId: crypto.randomUUID() },
      body: { expectedVersion: 1, note: 'SUSPECTED_FRAUD' },
    })
    expect(await answerOf(rejecting)).toMatchObject(refusal)

    expect((await pageOf(morgan, jordan)).id).toBe(jordan.customerId)
    const found = await app.send(searchCustomers, {
      cookie: morgan.cookie,
      body: { search: jordan.email },
    })
    expect(found.status).toBe(200)

    const frozen = await withCode(freeze, 'ops:customer:freeze', morgan, {
      params: { customerId: jordan.customerId },
      body: { expectedVersion: 1, reason: 'TAKEOVER_REPORTED' },
    })
    expect(frozen.status).not.toBe(403)

    app.pass(24 * 60)
    expect((await ask(morgan, jordan)).status).toBe(202)
  })

  it('is refused also what they asked before that, when it came slowly', async () => {
    const who = await staff('ops_reviewer')
    // A new app starts the hold and lets this session go on
    const startHold = () =>
      withTx(t.db, (tx) =>
        recordRecovery(tx, {
          kind: 'new_authenticator',
          user: { id: who.id, email: 'riley@example.com' },
          now: app.now(),
          requestId: 'req-test',
        })
      )
    // It begins once the server has let them in and waits for the rest
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await startHold()
          const rest = { expectedVersion: 1, note: 'SUSPECTED_FRAUD' }
          controller.enqueue(new TextEncoder().encode(JSON.stringify(rest)))
          controller.close()
        },
      },
      { highWaterMark: 0 }
    )
    const rejecting = await app.send(rejectHold, {
      cookie: who.cookie,
      params: { holdId: crypto.randomUUID() },
      body,
    })
    expect(await answerOf(rejecting)).toMatchObject({
      status: 403,
      code: 'RECOVERY_HOLD',
    })
  })
})

describe('taking a second factor away', () => {
  it('takes an admin who asks and somebody else who agrees', async () => {
    const jordan = await app.account()
    await codesFor(jordan)
    await t.db.insert(authPasskey).values({
      id: crypto.randomUUID(),
      userId: jordan.id,
      publicKey: 'cHVibGlj',
      credentialID: crypto.randomUUID(),
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    })
    const session = await app.signIn(jordan)
    const all = { apps: 1, codes: 10, passkeys: 1 }

    expect((await pageOf(admin, jordan)).secondFactor).toEqual({
      approval: { needed: true, because: null, pending: null },
      actions: { remove: { allowed: true } },
    })
    const asked = await ask(admin, jordan)
    expect(asked.status).toBe(202)
    const { approvalId } = (await asked.json()) as { approvalId: string }
    // Asking changes nothing about the customer
    expect(await factorsOf(jordan.id)).toEqual(all)
    expect(await app.isSignedIn(session)).toBe(true)
    expect(
      (await pageOf(admin, jordan)).secondFactor.approval.pending
    ).toMatchObject({ id: approvalId })

    const own = await agree(admin, approvalId)
    expect(await answerOf(own)).toMatchObject({
      status: 403,
      code: 'APPROVAL_OWN_REQUEST',
    })
    expect(await factorsOf(jordan.id)).toEqual(all)

    expect((await agree(reviewer, approvalId)).status).toBe(200)
    expect(await factorsOf(jordan.id)).toEqual({
      apps: 0,
      codes: 0,
      passkeys: 0,
    })
    expect(await app.isSignedIn(session)).toBe(false)

    const [recovery] = await t.db
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.userId, jordan.id))
    expect(recovery.kind).toBe('second_factor_removed')
    expect(recovery.holdsUntil.getTime()).toBeGreaterThan(
      Date.now() + 23 * 3_600_000
    )
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, jordan.id),
          eq(auditLog.action, 'auth.account.recovered')
        )
      )
    expect(row).toMatchObject({
      actorType: 'operator',
      actorId: reviewer.id,
      severity: 'high',
      after: {
        kind: 'second_factor_removed',
        checked: 'DOCUMENT_ON_VIDEO',
        requestedBy: admin.id,
        approvalId,
        passkeys: 1,
        sessionsEnded: 1,
      },
    })
    await app.work()
    expect(await mailSandbox()!.latestTo(jordan.email)).toMatchObject({
      subject: `Your ${siteConfig.brand} account has no second factor now`,
    })

    // The password alone gets in now, and that is what is left to know
    const { cookie } = await app.givePassword(jordan)
    expect(await app.isSignedIn(cookie)).toBe(true)
    expect(
      (await app.givePassword({ ...jordan, password: 'not the password' }))
        .status
    ).toBe(401)
    // Nothing more to take away
    expect((await pageOf(admin, jordan)).secondFactor.actions.remove).toEqual({
      allowed: false,
      reason: 'NO_SECOND_FACTOR',
      message: expect.any(String),
    })
    expect(await answerOf(await ask(admin, jordan))).toMatchObject({
      status: 409,
      code: 'NO_SECOND_FACTOR',
    })
  })

  it('makes the next app a step of its own: hold, mail, and nobody else is left inside', async () => {
    const jordan = await app.account()
    await fundTestCustomer(t, jordan.customerId, 500_00n)
    const { approvalId } = (await (await ask(admin, jordan)).json()) as {
      approvalId: string
    }
    expect((await agree(reviewer, approvalId)).status).toBe(200)

    // The first day is over, and so is its hold. Two people come with the
    // password, and one of them sets up an app of their own
    app.pass(25 * 60)
    const { cookie: other } = await app.givePassword(jordan)
    const { cookie } = await app.givePassword(jordan)
    const started = await callAuth(app.testAuth, '/two-factor/enable', {
      cookie,
      body: { password: jordan.password },
    })
    const { totpURI } = (await started.json()) as { totpURI: string }
    const code = await currentTotp(secretIn(totpURI), app.now())
    const confirmed = await app.send(confirmApp, { cookie, body: { code } })
    expect(confirmed.status).toBe(200)

    const steps = await t.db
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.userId, jordan.id))
      .orderBy(accountRecoveries.at)
    expect(steps.map(({ kind }) => kind)).toEqual([
      'second_factor_removed',
      'new_authenticator',
    ])
    const { holdsUntil } = steps[1]
    expect(await confirmed.json()).toMatchObject({
      nothingLeavesUntil: holdsUntil.toISOString(),
    })
    const payment = await app.sendWithCode(withdraw, {
      cookie,
      body: { amount: '450.00', fundingSourceId: 'fs_demo_checking' },
    })
    expect(await answerOf(payment)).toMatchObject({
      status: 409,
      code: 'RECOVERY_HOLD',
    })
    expect(await app.isSignedIn(cookie)).toBe(true)
    expect(await app.isSignedIn(other)).toBe(false)
    await app.work({ isDue: true })
    expect(await mailSandbox()!.latestTo(jordan.email)).toMatchObject({
      subject: `A new authenticator app for ${siteConfig.brand}`,
    })
  })

  it('is no reviewer’s to ask, needs a code, and is nobody’s for their own account', async () => {
    const jordan = await app.account()
    const byReviewer = await ask(reviewer, jordan)
    expect(byReviewer.status).toBe(403)
    expect(
      (await pageOf(reviewer, jordan)).secondFactor.actions.remove
    ).toEqual(
      expect.objectContaining({ reason: 'SECOND_FACTOR_REMOVE_NOT_PERMITTED' })
    )

    const withoutCode = await app.send(remove, {
      cookie: admin.cookie,
      params: { customerId: jordan.customerId },
      body: { expectedVersion: 1, checked: 'IN_PERSON' },
    })
    expect(await answerOf(withoutCode)).toMatchObject({
      status: 403,
      code: 'STEP_UP_REQUIRED',
    })

    const [own] = await t.db
      .select({ customerId: customers.id })
      .from(customers)
      .where(eq(customers.userId, admin.id))
    const forOwn = await ask(admin, { ...jordan, ...own })
    expect(forOwn.status).toBe(404)
    expect(
      await t.db
        .select()
        .from(accountRecoveries)
        .where(eq(accountRecoveries.userId, admin.id))
    ).toEqual([])
  })

  it('works on a frozen account, and not on a record that changed', async () => {
    const jordan = await app.account()
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, jordan.customerId))
    expect(await answerOf(await ask(admin, jordan, 1))).toMatchObject({
      status: 409,
      code: 'STALE_RECORD',
    })
    const asked = await ask(admin, jordan)
    expect(asked.status).toBe(202)
    const { approvalId } = (await asked.json()) as { approvalId: string }
    expect((await agree(reviewer, approvalId)).status).toBe(200)
    expect((await factorsOf(jordan.id)).apps).toBe(0)
  })

  it('is off once the customer signed in with the app they said was lost', async () => {
    const jordan = await app.account()
    const asked = async () => {
      const { approvalId } = (await (await ask(admin, jordan)).json()) as {
        approvalId: string
      }
      return approvalId
    }
    const first = await asked()
    expect(await app.isSignedIn(await app.signIn(jordan))).toBe(true)
    expect(await answerOf(await agree(reviewer, first))).toMatchObject({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    expect((await factorsOf(jordan.id)).apps).toBe(1)
    app.pass(1)
    await app.work()
    const [request] = await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, first))
    expect(request.state).toBe('lapsed')

    // The password alone is no news: it is what a thief may have
    const second = await asked()
    expect((await app.givePassword(jordan)).status).toBe(200)
    expect((await agree(reviewer, second)).status).toBe(200)
    expect((await factorsOf(jordan.id)).apps).toBe(0)
  })

  it('is not ended by somebody who has the password and no code', async () => {
    const jordan = await app.account()
    const asked = await ask(admin, jordan)
    const { approvalId } = (await asked.json()) as { approvalId: string }
    // What the sign-in form writes for some milliseconds, before it asks for
    // the code, just when the background work comes by
    const id = crypto.randomUUID()
    await t.db.insert(authSession).values({
      id,
      userId: jordan.id,
      token: id,
      createdAt: app.now(),
      updatedAt: app.now(),
      expiresAt: new Date(app.now().getTime() + 60_000),
    })
    await app.work()
    await t.db.delete(authSession).where(eq(authSession.id, id))
    expect((await agree(reviewer, approvalId)).status).toBe(200)
  })

  it('is off once the customer got back in by themselves', async () => {
    const jordan = await app.account()
    const codes = await codesFor(jordan)
    const { approvalId } = (await (await ask(admin, jordan)).json()) as {
      approvalId: string
    }
    // They found the paper with the codes after all
    const { cookie } = await app.givePassword(jordan)
    const back = await app.send(signInWithCode, {
      cookie,
      body: { code: codes[0] },
    })
    expect(back.status).toBe(200)
    expect(await answerOf(await agree(reviewer, approvalId))).toMatchObject({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    expect((await factorsOf(jordan.id)).apps).toBe(1)
    await app.work()
    const [request] = await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalId))
    expect(request).toMatchObject({
      state: 'lapsed',
      lapseReason: 'SUBJECT_CHANGED',
    })
  })
})
