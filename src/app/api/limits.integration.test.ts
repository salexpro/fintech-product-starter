import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { components } from '~lib/api/schema.gen'
import { customerLevels, customers, transfers } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { health } from '~server/ledger'
import { runBackgroundWork } from '~server/work/run'
import { fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { customersBelowZero } from '~test/setup/test-ledger'
import { createCallers, refusalOf, type Person } from '~test/support/callers'

import { POST as convert } from './v1/conversions/route'
import { POST as deposit } from './v1/deposits/route'
import { GET as getLimits } from './v1/me/limits/route'
import { POST as placeOrder } from './v1/orders/route'
import { POST as withdraw } from './v1/withdrawals/route'

// The limits as a customer meets them, through the routes. What the sums come
// to is tested in src/server/limits/room.integration.test.ts.

type Limits = components['schemas']['Limits']

const DAY = 24 * 3_600_000
const checking = 'fs_demo_checking'

let t: TestDb
let clock = new Date('2026-04-07T09:00:00.000Z')
const later = (ms: number, from = clock) => new Date(from.getTime() + ms)
const callers = createCallers(
  () => t,
  () => clock
)
const { call, callWithCode } = callers

beforeAll(async () => {
  t = await createTestDb({ poolMax: 40 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: callers.auth,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
})
afterEach(async () => {
  expect((await health(t.db)).ok).toBe(true)
  expect(await customersBelowZero(t)).toEqual([])
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

/** A customer whose checks passed so many days ago, with older dollars. */
async function customer(options: { days?: number; cents?: bigint } = {}) {
  const jordan = await callers.customer()
  await t.db
    .update(customers)
    .set({ verifiedAt: later(-(options.days ?? 100) * DAY) })
    .where(eq(customers.id, jordan.customerId))
  if (options.cents) await fundTestCustomer(t, jordan.customerId, options.cents)
  return jordan
}

const limitsOf = async (who: Person) => {
  const response = await call(getLimits, who)
  expect(response.status).toBe(200)
  return (await response.json()) as Limits
}

const pay = (who: Person, amount: string, key?: string) =>
  callWithCode(withdraw, who, {
    body: { amount, fundingSourceId: checking },
    key,
  })

const rowsOf = (customerId: string) =>
  t.db.select().from(transfers).where(eq(transfers.customerId, customerId))

/** Money from the bank, arrived. */
async function arrived(who: Person & { customerId: string }, amount: string) {
  const body = { amount, fundingSourceId: checking }
  expect((await call(deposit, who, { body })).status).toBe(201)
  for (let round = 0; round < 20; round += 1) {
    await runBackgroundWork(t.db, {
      budgetMs: 20_000,
      workerId: `test:${crypto.randomUUID()}`,
    })
    const [row] = await rowsOf(who.customerId)
    if (row.state === 'settled') return row
    clock = later(30_000)
  }
  throw new Error('The deposit did not arrive')
}

describe('GET /api/v1/me/limits', () => {
  it('says how much may move, how far it is used and what the level turns into', async () => {
    const jordan = await customer({ days: 10, cents: 1_500_00n })
    expect((await pay(jordan, '300.00')).status).toBe(201)

    expect(await limitsOf(jordan)).toEqual({
      level: 'new',
      nextLevel: { level: 'standard', at: later(20 * DAY).toISOString() },
      withdrawal: {
        day: { limit: '2000.00', used: '300.00' },
        month: { limit: '10000.00', used: '300.00' },
        room: {
          USD: { now: '1200.00', stop: 'BALANCE', next: null },
          ACUSD: { now: '0.000000', stop: 'BALANCE', next: null },
        },
      },
      deposit: {
        day: { limit: '5000.00', used: '0.00' },
        month: { limit: '20000.00', used: '0.00' },
        room: {
          USD: {
            now: '5000.00',
            stop: 'LIMIT_24_HOURS',
            next: { at: later(20 * DAY).toISOString(), more: '20000.00' },
          },
        },
      },
      held: { amount: '0.00', clearAt: null, days: 5 },
      unsettled: { amount: '0.00', settlesAt: null },
      recoveryHoldUntil: null,
    })
  })
})

describe('a payment there is no room for', () => {
  it('is refused with what may move instead, and that is let through', async () => {
    const jordan = await customer({ days: 10, cents: 9_000_00n })
    const refused = await refusalOf(await pay(jordan, '2000.01'))
    expect(refused).toMatchObject({
      status: 409,
      code: 'LIMIT_REACHED',
      detail:
        'Your limit is $2,000.00 in 24 hours. You can send $2,000.00 now. $7,000.00 more from April 27, 09:00 UTC.',
    })
    expect(refused.room).toEqual((await limitsOf(jordan)).withdrawal.room.USD)
    expect(await rowsOf(jordan.customerId)).toEqual([])

    expect((await pay(jordan, refused.room!.now)).status).toBe(201)
    expect((await limitsOf(jordan)).withdrawal.room.USD.now).toBe('0.00')
  })

  it('goes through under the same key and with the same code once there is room', async () => {
    const jordan = await customer({ days: 10, cents: 9_000_00n })
    const ask = {
      body: { amount: '2000.01', fundingSourceId: checking },
      key: crypto.randomUUID(),
    }
    const refused = await callWithCode(withdraw, jordan, ask)
    expect((await refusalOf(refused)).code).toBe('LIMIT_REACHED')
    // Staff put them on another level a minute later
    clock = later(60_000)
    await t.db.insert(customerLevels).values({
      customerId: jordan.customerId,
      level: 'standard',
      note: 'FUNDS_CONFIRMED',
      setBy: 'test',
      setAt: clock,
    })
    expect((await call(withdraw, jordan, ask)).status).toBe(201)
    // It was spent by that
    const again = { ...ask, key: crypto.randomUUID() }
    expect((await refusalOf(await call(withdraw, jordan, again))).code).toBe(
      'STEP_UP_REQUIRED'
    )
  })

  it('is one from a bank as well', async () => {
    const jordan = await customer({ days: 10 })
    const ask = (amount: string) =>
      call(deposit, jordan, { body: { amount, fundingSourceId: checking } })
    expect((await ask('4999.00')).status).toBe(201)
    expect(await refusalOf(await ask('1.01'))).toMatchObject({
      status: 409,
      code: 'LIMIT_REACHED',
      room: { now: '1.00', stop: 'LIMIT_24_HOURS' },
    })
    expect((await ask('1.00')).status).toBe(201)
  })
})

describe('a deposit that arrived a moment ago', () => {
  it('can be converted and traded, and cannot leave', async () => {
    const jordan = await customer()
    const { settledAt } = await arrived(jordan, '400.00')

    const clearAt = later(5 * DAY, settledAt!).toISOString()
    expect(await limitsOf(jordan)).toMatchObject({
      held: { amount: '400.00', clearAt, days: 5 },
    })
    expect(await refusalOf(await pay(jordan, '1.00'))).toMatchObject({
      status: 409,
      code: 'DEPOSIT_NOT_CLEARED',
      room: {
        now: '0.00',
        stop: 'DEPOSIT_NOT_CLEARED',
        next: { at: clearAt, more: '400.00' },
      },
    })

    const mint = { direction: 'mint', amount: '100.00' }
    expect((await call(convert, jordan, { body: mint })).status).toBe(201)
    const buy = { symbol: 'ACME', side: 'buy', type: 'market', quantity: '1' }
    expect((await call(placeOrder, jordan, { body: buy })).status).toBe(201)
  })
})

describe('many requests of one customer at the same moment', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => index)

  it('lets three withdrawals of twenty through, with room for three', async () => {
    const jordan = await customer({ cents: 90_000_00n })
    // Amounts of their own, so that no two wait for the code of the other
    const answers = await Promise.all(
      twenty.map((cent) =>
        pay(jordan, `3000.${String(cent).padStart(2, '0')}`).then(refusalOf)
      )
    )
    const statuses = answers.map(({ status }) => status)
    expect(statuses.filter((status) => status === 201)).toHaveLength(3)
    expect(
      new Set(
        answers.flatMap(({ status, code }) => (status === 201 ? [] : [code]))
      )
    ).toEqual(new Set(['LIMIT_REACHED']))

    const rows = await rowsOf(jordan.customerId)
    expect(rows).toHaveLength(3)
    expect(rows.reduce((sum, { amount }) => sum + amount, 0n)).toBeLessThan(
      9_001_00n
    )
  })

  it('has orders, conversions, deposits and withdrawals wait for each other and not for ever', async () => {
    const jordan = await customer({ cents: 90_000_00n })
    const answers = await Promise.all(
      twenty.slice(0, 8).flatMap((cent) => {
        const amount = `10.0${cent}`
        return [
          pay(jordan, amount),
          call(deposit, jordan, {
            body: { amount, fundingSourceId: checking },
          }),
          call(convert, jordan, { body: { direction: 'mint', amount } }),
          call(placeOrder, jordan, {
            body: {
              symbol: 'ACME',
              side: 'buy',
              type: 'market',
              quantity: '1',
            },
          }),
        ]
      })
    )
    expect(answers.map(({ status }) => status)).toEqual(
      Array.from({ length: 32 }, () => 201)
    )
  })
})
