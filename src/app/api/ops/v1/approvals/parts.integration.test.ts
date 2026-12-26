import { and, desc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { components } from '~lib/api/schema.gen'
import {
  approvalRequests,
  auditLog,
  screeningHolds,
  type transfers,
} from '~server/db/schema'
import type { ScreeningHold } from '~server/compliance/holds'
import { setRouteRuntime } from '~server/http/runtime'
import { WATCHED_COUNTERPARTIES } from '~server/providers/screening/mock'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'
import { parkedTestDeposit, reviewedTestSend } from '~test/setup/test-transfer'
import { createCallers, type Person } from '~test/support/callers'

import { POST as rejectHold } from '../holds/[holdId]/reject/route'
import { POST as releaseHold } from '../holds/[holdId]/release/route'
import { GET as getHold } from '../holds/[holdId]/route'
import { POST as resolveTransfer } from '../transfers/[transferId]/resolve/route'
import { POST as approveTravelRule } from '../travel-rule/[transferId]/approve/route'
import { GET as getTravelRule } from '../travel-rule/[transferId]/route'
import { POST as approve } from './[approvalId]/approve/route'
import { GET as getApproval } from './[approvalId]/route'

// A payment that one person lets through in parts, through the routes. From
// 1,000 dollars on it takes two people, and the parts are added up.

type Transfer = typeof transfers.$inferSelect

const DAY = 24 * 3_600_000

let t: TestDb
let clock = new Date()
let from: string | null = '1000'
const callers = createCallers(
  () => t,
  () => clock
)
const { call, callWithCode, giveCode } = callers

let riley: Person
let morgan: Person
let avery: Person

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: callers.auth,
    stepUpEnforcement: 'on',
    get secondApprovalFrom() {
      return from
    },
    now: () => clock,
  })
  riley = await callers.staff('Riley Chen', ['ops_reviewer'])
  morgan = await callers.staff('Morgan Lee', ['ops_admin'])
  avery = await callers.staff('Avery Hart', ['ops_admin'])
})
let minutes = 0
beforeEach(() => {
  from = '1000'
  // The audit log is dated by the database, so the clock is the real one,
  // some minutes ahead: each test has its own rate limits
  minutes += 2
  clock = new Date(Date.now() + minutes * 60_000)
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const customerId = async () => (await createTestCustomer(t)).id

/** An open hold on a payout of so many cents, to an account on the watch list. */
const holdOf = (customer: string, cents: bigint) =>
  openTestHold(t, {
    customerId: customer,
    request: {
      amount: cents,
      counterparty: {
        kind: 'bank_account',
        reference: WATCHED_COUNTERPARTIES[0].reference,
      },
    },
  })

const release = (
  who: Person,
  { id, version }: ScreeningHold,
  said: { onlyAsk?: boolean } = {}
) =>
  callWithCode(releaseHold, who, {
    params: { holdId: id },
    body: { expectedVersion: version, note: 'FALSE_MATCH', ...said },
  })

/** Opens a hold and releases it: 200 with one person, 202 with two. */
const letGo = async (who: Person, customer: string, cents: bigint) =>
  (await release(who, await holdOf(customer, cents))).status

const resolve = (
  who: Person,
  { id, version }: Transfer,
  to: string,
  said: { onlyAsk?: boolean } = {}
) =>
  callWithCode(resolveTransfer, who, {
    params: { transferId: id },
    body: {
      to,
      note: 'CONFIRMED_WITH_BANK',
      expectedVersion: version,
      ...said,
    },
  })

const stateOf = async ({ id }: ScreeningHold) =>
  (await t.db.select().from(screeningHolds).where(eq(screeningHolds.id, id)))[0]
    .state

describe('a payment released in parts', () => {
  it('takes two people for the part that reaches the amount, and says why to both', async () => {
    const jordan = await customerId()
    expect(await letGo(riley, jordan, 400_00n)).toBe(200)
    expect(await letGo(riley, jordan, 300_00n)).toBe(200)

    const third = await holdOf(jordan, 300_00n)
    const page = await call(getHold, riley, { params: { holdId: third.id } })
    expect(
      ((await page.json()) as components['schemas']['Hold']).approval
    ).toEqual({
      needed: true,
      because:
        'You released or resolved $700.00 for this customer in the last 24 hours. With this it is $1,000.00, and from $1,000.00 on it takes two people.',
      pending: null,
    })
    expect((await release(riley, third)).status).toBe(202)
    expect(await stateOf(third)).toBe('open')

    const [waiting] = await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, third.id))
    const read = await call(getApproval, morgan, {
      params: { approvalId: waiting.id },
    })
    expect(await read.json()).toMatchObject({
      amount: '300.00',
      because:
        'On its own this takes one person. Whoever asked had released or resolved $700.00 for this customer in the 24 hours before.',
    })
    const approved = await callWithCode(approve, morgan, {
      params: { approvalId: waiting.id },
      body: { expectedVersion: 1 },
    })
    expect(approved.status).toBe(200)
    expect(await stateOf(third)).toBe('released')

    // Two people saw that one, so it does not count for either of them
    expect(await letGo(riley, jordan, 299_99n)).toBe(200)
    expect(await letGo(morgan, jordan, 999_99n)).toBe(200)
    expect(await letGo(riley, jordan, 1n)).toBe(202)
  })

  it('is added up for each person and each customer', async () => {
    const [jordan, sam] = [await customerId(), await customerId()]
    expect(await letGo(riley, jordan, 900_00n)).toBe(200)
    expect(await letGo(riley, sam, 900_00n)).toBe(200)
    expect(await letGo(morgan, jordan, 900_00n)).toBe(200)
    for (const [who, customer] of [
      [riley, jordan],
      [riley, sam],
      [morgan, jordan],
    ] as const) {
      expect(await letGo(who, customer, 100_00n)).toBe(202)
    }
  })

  it('counts holds, parked transfers and Travel Rule records together', async () => {
    const jordan = await customerId()
    expect(await letGo(morgan, jordan, 400_00n)).toBe(200)
    const parked = await parkedTestDeposit(t, {
      customerId: jordan,
      cents: 300_00n,
      now: clock,
    })
    expect((await resolve(morgan, parked, 'failed')).status).toBe(200)
    // 25 ACUSD
    const send = await reviewedTestSend(t, { customerId: jordan, now: clock })
    const passed = await callWithCode(approveTravelRule, morgan, {
      params: { transferId: send.id },
      body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 2 },
    })
    expect(passed.status).toBe(200)

    // 725 so far
    expect(await letGo(morgan, jordan, 275_00n)).toBe(202)
    expect(await letGo(morgan, jordan, 274_99n)).toBe(200)
  })

  it('counts a send once, however many gates it passes', async () => {
    from = '40'
    const jordan = await customerId()
    // 25 ACUSD, held by screening first, and then by its Travel Rule record
    const send = await reviewedTestSend(t, { customerId: jordan, now: clock })
    const hold = await openTestHold(t, {
      customerId: jordan,
      request: {
        subject: { type: 'transfer', id: send.id },
        asset: send.asset as 'ACUSD',
        amount: send.amount,
        counterparty: {
          kind: 'chain_address',
          reference: WATCHED_COUNTERPARTIES[2].reference,
        },
      },
    })
    expect((await release(riley, hold)).status).toBe(200)

    const params = { transferId: send.id }
    const page = await call(getTravelRule, riley, { params })
    expect(
      ((await page.json()) as components['schemas']['TravelRule']).approval
    ).toMatchObject({ needed: false, because: null })
    const passed = await callWithCode(approveTravelRule, riley, {
      params,
      body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 2 },
    })
    expect(passed.status).toBe(200)

    // So another payment is added to 25 dollars, and not to 50
    expect(await letGo(riley, jordan, 15_00n)).toBe(202)
    expect(await letGo(riley, jordan, 14_99n)).toBe(200)
  })

  it('does not count what lets nothing through', async () => {
    const jordan = await customerId()
    const refused = await holdOf(jordan, 900_00n)
    expect(
      (
        await call(rejectHold, morgan, {
          params: { holdId: refused.id },
          body: { expectedVersion: refused.version, note: 'CONFIRMED_MATCH' },
        })
      ).status
    ).toBe(200)
    // Carrying on decides nothing here: the provider is asked again
    const parked = await parkedTestDeposit(t, {
      customerId: jordan,
      cents: 900_00n,
      now: clock,
    })
    expect((await resolve(morgan, parked, 'created')).status).toBe(200)
    expect(await letGo(morgan, jordan, 999_99n)).toBe(200)
  })

  it('is over after 24 hours', async () => {
    const jordan = await customerId()
    expect(await letGo(riley, jordan, 900_00n)).toBe(200)
    const [{ at }] = await t.db
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorId, riley.id),
          eq(auditLog.action, 'compliance.hold.released')
        )
      )
      .orderBy(desc(auditLog.id))
      .limit(1)
    const first = await holdOf(jordan, 100_00n)
    clock = new Date(at.getTime() + DAY)
    expect((await release(riley, first)).status).toBe(202)
    // Postgres keeps the time finer than a millisecond
    clock = new Date(at.getTime() + DAY + 1)
    expect(await letGo(riley, jordan, 100_00n)).toBe(200)
  })

  it('only asks when the page said so, though one person is enough by now', async () => {
    const jordan = await customerId()
    // The sum of the day made the page say "Ask to release". It is over by
    // the time the button is pressed, which is the same as none at all
    const hold = await holdOf(jordan, 100_00n)
    expect((await release(riley, hold, { onlyAsk: true })).status).toBe(202)
    expect(await stateOf(hold)).toBe('open')

    const parked = await parkedTestDeposit(t, {
      customerId: jordan,
      cents: 100_00n,
      now: clock,
    })
    expect(
      (await resolve(morgan, parked, 'failed', { onlyAsk: true })).status
    ).toBe(202)

    const send = await reviewedTestSend(t, { customerId: jordan, now: clock })
    const asked = await callWithCode(approveTravelRule, morgan, {
      params: { transferId: send.id },
      body: {
        note: 'DATA_SENT_ANOTHER_WAY',
        expectedVersion: 2,
        onlyAsk: true,
      },
    })
    expect(asked.status).toBe(202)
    // A code that was given for asking does not let it go
    const other = await holdOf(jordan, 100_00n)
    const params = { holdId: other.id }
    const body = { expectedVersion: other.version, note: 'FALSE_MATCH' }
    await giveCode(releaseHold, riley, {
      params,
      body: { ...body, onlyAsk: true },
    })
    expect((await call(releaseHold, riley, { params, body })).status).toBe(403)
    expect(await stateOf(other)).toBe('open')
  })

  it('is one sum for two releases at the same moment', async () => {
    for (let round = 0; round < 8; round += 1) {
      const jordan = await customerId()
      const both = [
        await holdOf(jordan, 600_00n),
        await holdOf(jordan, 600_00n),
      ]
      const statuses = await Promise.all(
        both.map(async (hold) => (await release(avery, hold)).status)
      )
      expect(statuses.sort()).toEqual([200, 202])
    }
  })

  it('is nothing to ask about while the setting is off', async () => {
    from = null
    const jordan = await customerId()
    expect(await letGo(riley, jordan, 900_00n)).toBe(200)
    expect(await letGo(riley, jordan, 900_00n)).toBe(200)
  })
})
