import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import {
  accountRecoveries,
  mockProviderRecords,
  outboxEvents,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { health } from '~server/ledger'
import { mailSandbox } from '~server/providers/email'
import { railsProvider } from '~server/providers/rails'
import { createMockRails } from '~server/providers/rails/mock'
import { currentTotp } from '~test/setup/test-auth'
import { fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { customersBelowZero } from '~test/setup/test-ledger'
import {
  answerOf,
  createRecoveryHarness,
  type Account,
} from '~test/support/recovery'

import { POST as deposit } from '../deposits/route'
import { GET as getLimits } from '../me/limits/route'
import { POST as placeOrder } from '../orders/route'
import { GET as getTransfer } from '../transfers/[transferId]/route'
import { POST as withdraw } from '../withdrawals/route'
import { POST as signInWithCode } from './backup-code/route'
import { POST as askForLink } from './password-link/route'
import { POST as setPassword } from './password/route'

// After any recovery nothing leaves for a day: not what is asked for after
// it, and not what was on its way.

const HOUR = 60

let t: TestDb
let app: ReturnType<typeof createRecoveryHarness>

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  app = createRecoveryHarness(t)
})
afterEach(async () => {
  app.onTime()
  expect((await health(t.db)).ok).toBe(true)
  expect(await customersBelowZero(t)).toEqual([])
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

/** A customer with 500 dollars, an app and ten backup codes. */
async function customer() {
  const who = await app.account()
  await fundTestCustomer(t, who.customerId, 500_00n)
  const codes = await withTx(t.db, (tx) =>
    app.testAuth.adapter.recovery!.backupCodes.make(tx, who.id, app.now())
  )
  return { ...who, codes }
}

const pay = (cookie: string, amount = '30.00') =>
  app.sendWithCode(withdraw, {
    cookie,
    body: { amount, fundingSourceId: 'fs_demo_checking' },
  })

/** Gets back in with a backup code, and answers with the new session. */
async function recover(who: Account & { codes: string[] }, index = 0) {
  const { cookie } = await app.givePassword(who)
  const response = await app.send(signInWithCode, {
    cookie,
    body: { code: who.codes[index] },
  })
  expect(response.status).toBe(200)
  return app.cookieOf(response)
}

const transferOf = async (customerId: string) => {
  const [row] = await t.db
    .select()
    .from(transfers)
    .where(eq(transfers.customerId, customerId))
  return row
}

/** Whether the bank was handed the payout. */
const isAtBank = async (transferId: string) => {
  const rows = await t.db
    .select()
    .from(mockProviderRecords)
    .where(eq(mockProviderRecords.idempotencyKey, `payout:${transferId}`))
  return rows.length > 0
}

const clearedEventOf = async (transferId: string) => {
  const [event] = await t.db
    .select()
    .from(outboxEvents)
    .where(
      sql`${outboxEvents.aggregateId} = ${transferId} and ${outboxEvents.type} = 'transfer.cleared'`
    )
  return event
}

describe('a payment asked for after a recovery', () => {
  it('is refused a minute later, and goes out a day later', async () => {
    const who = await customer()
    const cookie = await recover(who)
    const [{ holdsUntil }] = await t.db
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.userId, who.id))
    app.pass(1)
    const refused = await answerOf(await pay(cookie))
    expect(refused).toMatchObject({
      status: 409,
      code: 'RECOVERY_HOLD',
      room: {
        now: '0.00',
        stop: 'RECOVERY_HOLD',
        next: { at: holdsUntil.toISOString(), more: '500.00' },
      },
    })
    expect(refused).toHaveProperty(
      'detail',
      expect.stringMatching(
        /^You got back into your account a short while ago\. .* You can send \$500\.00 from \w+ \d+, \d\d:\d\d UTC\.$/
      )
    )
    expect(await transferOf(who.customerId)).toBeUndefined()

    const limits = await (await app.send(getLimits, { cookie })).json()
    expect(limits).toMatchObject({
      recoveryHoldUntil: holdsUntil.toISOString(),
      withdrawal: {
        room: { USD: { now: '0.00' }, ACUSD: { now: '0.000000' } },
      },
    })

    app.pass(24 * HOUR - 2)
    expect((await pay(cookie)).status).toBe(409)
    app.pass(2)
    expect((await pay(cookie)).status).toBe(201)
  })

  it('is refused after a new password too, and each step begins the day again', async () => {
    const who = await customer()
    await app.send(askForLink, { body: { email: who.email } })
    await app.work()
    const mail = await mailSandbox()!.latestTo(who.email)
    const back = await app.send(setPassword, {
      body: {
        token: /#(\S+)/.exec(mail!.text)![1],
        password: 'another long password',
        proof: { method: 'totp', code: await currentTotp(who.totpSecret!) },
      },
    })
    expect(back.status).toBe(200)
    expect((await pay(app.cookieOf(back))).status).toBe(409)

    app.pass(23 * HOUR)
    // The waiting sign-in runs out by the app's clock, which is ahead
    const { cookie: waiting } = await app.givePassword({
      ...who,
      password: 'another long password',
    })
    await t.db.execute(
      sql`update auth_verification set expires_at = expires_at + interval '2 days'`
    )
    const again = await app.send(signInWithCode, {
      cookie: waiting,
      body: { code: who.codes[0] },
    })
    expect(again.status).toBe(200)
    app.pass(2 * HOUR)
    // A day after the first step, and two hours after the second
    expect((await pay(app.cookieOf(again))).status).toBe(409)
    app.pass(22 * HOUR)
    expect((await pay(app.cookieOf(again))).status).toBe(201)
  })

  it('does not keep the customer from trading or adding money', async () => {
    const who = await customer()
    const cookie = await recover(who)
    const order = await app.send(placeOrder, {
      cookie,
      body: { symbol: 'ACME', side: 'buy', type: 'market', quantity: '1' },
    })
    expect(order.status).toBe(201)
    const added = await app.send(deposit, {
      cookie,
      body: { amount: '20.00', fundingSourceId: 'fs_demo_checking' },
    })
    expect(added.status).toBe(201)
    await app.work()
  })
})

describe('a payment that was on its way', () => {
  it('waits for the day to pass, and goes out by itself then', async () => {
    const who = await customer()
    expect((await pay(await app.signIn(who))).status).toBe(201)
    const cookie = await recover(who)
    const { id } = await transferOf(who.customerId)

    const run = await app.work()
    expect(run.outbox).toMatchObject({ retried: 0, dead: 0 })
    expect(await transferOf(who.customerId)).toMatchObject({
      state: 'submitting',
    })
    expect(await isAtBank(id)).toBe(false)
    // Put off, and not failed: no try is counted, so none is ever the last
    const event = await clearedEventOf(id)
    expect(event).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: null,
    })
    const [{ holdsUntil }] = await t.db
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.userId, who.id))
    expect(
      Math.abs(event.nextAttemptAt.getTime() - holdsUntil.getTime())
    ).toBeLessThan(5_000)
    // The person sees until when it waits
    const seen = await app.send(getTransfer, {
      cookie,
      params: { transferId: id },
    })
    expect(await seen.json()).toMatchObject({
      waitsUntil: holdsUntil.toISOString(),
    })

    // An early run asks again and changes nothing
    app.pass(23 * HOUR)
    await app.work({ isDue: true })
    expect(await isAtBank(id)).toBe(false)
    app.pass(HOUR)
    await app.work({ isDue: true })
    expect(await isAtBank(id)).toBe(true)
    expect(await transferOf(who.customerId)).toMatchObject({
      state: 'submitted',
    })
  })

  it('is promised no time while it is in review', async () => {
    const who = await customer()
    // Screening asks for a review of what ends in 66 cents
    expect((await pay(await app.signIn(who), '30.66')).status).toBe(201)
    await app.work()
    const { id, state } = await transferOf(who.customerId)
    expect(state).toBe('held')
    const cookie = await recover(who)
    const seen = await app.send(getTransfer, {
      cookie,
      params: { transferId: id },
    })
    expect(await seen.json()).toMatchObject({
      transfer: { state: 'in_review' },
      waitsUntil: null,
    })
  })

  it('is over before the recovery, or is not handed over at all', async () => {
    const who = await customer()
    expect((await pay(await app.signIn(who))).status).toBe(201)
    const { id } = await transferOf(who.customerId)

    // A bank that takes its time with the call
    const bank = createMockRails()
    let reached = () => {}
    let letGo = () => {}
    const atBank = new Promise<void>((resolve) => (reached = resolve))
    const gate = new Promise<void>((resolve) => (letGo = resolve))
    railsProvider.override({
      ...bank,
      async submitPayout(input) {
        reached()
        await gate
        return bank.submitPayout(input)
      },
    })
    try {
      const working = app.work()
      await atBank
      let isBack = false
      const recovering = recover(who).then(() => (isBack = true))
      await new Promise((resolve) => setTimeout(resolve, 400))
      // Nobody is told that nothing leaves while something is leaving
      expect(isBack).toBe(false)
      letGo()
      await Promise.all([working, recovering])
    } finally {
      railsProvider.override(undefined)
    }
    expect(await transferOf(who.customerId)).toMatchObject({
      id,
      state: 'submitted',
    })
  })

  it('keeps what an earlier try may have done, when it waits after one', async () => {
    const who = await customer()
    expect((await pay(await app.signIn(who))).status).toBe(201)
    const { id } = await transferOf(who.customerId)
    const bank = createMockRails()
    railsProvider.override({
      ...bank,
      async submitPayout() {
        throw new Error('socket hang up')
      },
    })
    try {
      await app.work()
    } finally {
      railsProvider.override(undefined)
    }
    expect(await clearedEventOf(id)).toMatchObject({ attempts: 1 })
    await recover(who)
    await app.work({ isDue: true })
    // Still one try, so a refusal later is not taken for the first answer
    expect(await clearedEventOf(id)).toMatchObject({
      status: 'pending',
      attempts: 1,
    })
    expect(await isAtBank(id)).toBe(false)
  })
})
