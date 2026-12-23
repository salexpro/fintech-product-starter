import { readFileSync } from 'node:fs'

import { and, desc, eq, like, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { ASSETS } from '~domain/money/assets'
import { rescale } from '~domain/money/decimal'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import type { Customer } from '~server/customers/customers'
import {
  auditLog,
  conversions,
  idempotencyRecords,
  stateTransitions,
  ledgerAccounts,
  ledgerBalances,
  outboxEvents,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { balanceOf, customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import { CONVERSION_SWEEPER } from '~server/conversions/events'
import { submitConversion } from '~server/conversions/progress'
import { withTx } from '~server/db/client'
import { migrationsFolder } from '~server/db/migrate'
import type { OutboxEvent } from '~server/outbox/handlers'
import { requeueDead } from '~server/outbox/requeue'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import {
  createMockIssuer,
  issuerProvider,
  type IssuerPort,
} from '~server/providers/issuer'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getConversionRoute } from './[conversionId]/route'
import {
  GET as listConversionsRoute,
  POST as createConversionRoute,
} from './route'

// A detail read can be caught between two commits. This hook lets a
// test commit a move after the row was read and before its moves are,
// to show the parts of one answer still agree (one snapshot).
const betweenReads = vi.hoisted(() => ({
  run: null as null | (() => Promise<unknown>),
}))
vi.mock('~server/transitions/record', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/transitions/record')>()
  return {
    ...actual,
    timelineOf: async (...args: Parameters<typeof actual.timelineOf>) => {
      const run = betweenReads.run
      betweenReads.run = null
      if (run) await run()
      return actual.timelineOf(...args)
    },
  }
})

// Conversions end to end: the routes, the real outbox and sweepers, and
// the mock issuer on a clock the test moves. After every commit, the
// customer's dollars and ACUSD together are what they are owed.

type ApiConversion = components['schemas']['Conversion']
type Handler = (request: Request, context: RouteContext) => Promise<Response>

const DELAY_SECONDS = 20

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-03-02T09:00:00.000Z')
const mockIssuer = () => createMockIssuer({ delaySeconds: () => DELAY_SECONDS })

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
})

afterAll(async () => {
  issuerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  issuerProvider.override(mockIssuer())
  clock = new Date(clock.getTime() + 60 * 60 * 1000)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await expectLedgerClean()
})

interface Holder {
  customer: Customer
  cookie: string
}

async function holder(cents = 0n): Promise<Holder> {
  const user = await createTestUser(testAuth, t)
  const customer = await createTestCustomer(t, { userId: user.id })
  if (cents > 0n) await fundTestCustomer(t, customer.id, cents)
  return { customer, cookie: await signIn(testAuth, user) }
}

function request(
  handler: Handler,
  method: 'GET' | 'POST',
  path: string,
  options: {
    cookie: string
    body?: unknown
    key?: string
    params?: Record<string, string>
  }
) {
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: options.cookie })
  if (options.body !== undefined)
    headers.set('content-type', 'application/json')
  if (method === 'POST') {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handler(
    new Request(`${TEST_ORIGIN}${path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const convert = (
  who: Holder,
  body: { direction: 'mint' | 'burn'; amount: string },
  key?: string
) =>
  request(createConversionRoute, 'POST', '/api/v1/conversions', {
    cookie: who.cookie,
    body,
    key,
  })

async function converted(
  who: Holder,
  body: { direction: 'mint' | 'burn'; amount: string }
): Promise<ApiConversion> {
  const response = await convert(who, body)
  expect(response.status).toBe(201)
  return ((await response.json()) as { conversion: ApiConversion }).conversion
}

async function show(who: Holder, conversionId: string) {
  const response = await request(
    getConversionRoute,
    'GET',
    `/api/v1/conversions/${conversionId}`,
    { cookie: who.cookie, params: { conversionId } }
  )
  expect(response.status).toBe(200)
  return (await response.json()) as {
    conversion: ApiConversion
    timeline: components['schemas']['TimelineEntry'][]
  }
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 10_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

/** Moves the clock, and lets two runs ask the issuer and take the answer. */
async function advance(seconds: number) {
  clock = new Date(clock.getTime() + seconds * 1000)
  for (let run = 0; run < 3; run += 1) await work()
}

async function balancesOf(who: Holder) {
  const rows = await customerBalances(t.db, who.customer.id)
  return Object.fromEntries(
    rows.map((row) => [
      row.asset.code,
      { available: row.available, pending: row.pending, locked: row.locked },
    ])
  )
}

/**
 * What the customer sees they have, in cents: available, pending and
 * locked, of dollars and of ACUSD taken one to one.
 */
async function visibleTotal(who: Holder): Promise<bigint> {
  let total = 0n
  for (const row of await customerBalances(t.db, who.customer.id)) {
    const sum = row.available + row.pending + row.locked
    if (row.asset.code === 'USD') total += sum
    if (row.asset.code === 'ACUSD') {
      total += rescale(sum, ASSETS.ACUSD.scale, ASSETS.USD.scale, 'down')
    }
  }
  return total
}

/** The journals of a conversion, in the order they were posted. */
async function journalsOf(conversionId: string) {
  const rows = await t.db.execute<{ kind: string }>(sql`
    SELECT j.kind
      FROM ledger_journals j
      JOIN ledger_entries e ON e.journal_id = j.id
     WHERE j.reference = ${conversionId}
     GROUP BY j.id, j.kind
     ORDER BY min(e.id)
  `)
  return rows.rows.map((row) => row.kind)
}

/** After every scenario: balanced, nothing locked, the supply backed. */
async function expectLedgerClean() {
  expect(await health(t.db)).toMatchObject({ ok: true })

  const open = await t.db
    .select({ id: conversions.id })
    .from(conversions)
    .where(sql`${conversions.state} in ('locked', 'submitted')`)
  expect(open).toEqual([])

  const leftOver = await t.db
    .select({ code: ledgerAccounts.code, bucket: ledgerBalances.bucket })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(
      and(
        like(ledgerAccounts.code, 'cust:%'),
        sql`${ledgerBalances.bucket} in ('locked', 'due', 'pending')`,
        sql`${ledgerBalances.amount} <> 0`
      )
    )
  expect(leftOver).toEqual([])

  // With nothing in flight, the dollars in the reserve back every ACUSD
  const reserved = await balanceOf(
    t.db,
    PLATFORM_ACCOUNTS.reserve.code,
    'USD',
    'reserved'
  )
  const issued = await balanceOf(
    t.db,
    PLATFORM_ACCOUNTS.circulation.code,
    'ACUSD',
    'circulation'
  )
  expect(rescale(reserved, 2, 6, 'down')).toBe(issued)

  const dead = await t.db
    .select({ id: outboxEvents.id })
    .from(outboxEvents)
    .where(eq(outboxEvents.status, 'dead'))
  expect(dead).toEqual([])
}

describe('dollars to ACUSD', () => {
  it('locks, then shows the ACUSD as pending once the issuer accepts, then as available', async () => {
    const who = await holder(500_00n)
    const owed = await visibleTotal(who)

    const conversion = await converted(who, {
      direction: 'mint',
      amount: '120',
    })
    expect(conversion).toMatchObject({
      direction: 'mint',
      from: 'USD',
      to: 'ACUSD',
      usdAmount: '120.00',
      acusdAmount: '120.000000',
      state: 'locked',
      displayState: 'in_progress',
    })
    expect(await balancesOf(who)).toEqual({
      USD: { available: 380_00n, pending: 0n, locked: 120_00n },
    })
    expect(await visibleTotal(who)).toBe(owed)

    // The issuer accepts: reserve and submit land in one commit
    await work()
    expect((await show(who, conversion.id)).conversion.state).toBe('submitted')
    expect(await journalsOf(conversion.id)).toEqual([
      'conversion.mint.locked',
      'conversion.mint.reserved',
      'conversion.mint.submitted',
    ])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 380_00n, pending: 0n, locked: 0n },
      ACUSD: { available: 0n, pending: 120_000_000n, locked: 0n },
    })
    expect(await visibleTotal(who)).toBe(owed)

    await advance(DELAY_SECONDS - 5)
    expect((await show(who, conversion.id)).conversion.displayState).toBe(
      'in_progress'
    )
    await advance(10)
    const done = await show(who, conversion.id)
    expect(done.conversion).toMatchObject({
      state: 'confirmed',
      displayState: 'confirmed',
    })
    // The states a customer is shown, as the conversion's displayState
    expect(done.timeline.map((entry) => [entry.state, entry.tone])).toEqual([
      ['in_progress', 'done'],
      ['in_progress', 'done'],
      ['confirmed', 'done'],
    ])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 380_00n, pending: 0n, locked: 0n },
      ACUSD: { available: 120_000_000n, pending: 0n, locked: 0n },
    })
    expect(await visibleTotal(who)).toBe(owed)
  })
})

describe('the audit trail of a conversion', () => {
  it.each(['mint', 'burn'] as const)(
    'has a row for every move of a %s',
    async (direction) => {
      const who = await holder(100_00n)
      if (direction === 'burn') {
        await converted(who, { direction: 'mint', amount: '50' })
        await work()
        await advance(DELAY_SECONDS + 5)
      }
      const conversion = await converted(who, { direction, amount: '30' })
      await work()
      await advance(DELAY_SECONDS + 5)
      expect((await show(who, conversion.id)).conversion.state).toBe(
        'confirmed'
      )

      const rows = await t.db
        .select({ action: auditLog.action, after: auditLog.after })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityType, 'conversion'),
            eq(auditLog.entityId, conversion.id)
          )
        )
        .orderBy(auditLog.id)
      expect(rows.map((row) => row.action)).toEqual([
        'conversions.conversion.requested',
        'conversions.conversion.submitted',
        'conversions.conversion.confirmed',
      ])
      expect(rows[1].after).toMatchObject({ state: 'submitted' })
      expect(rows[1].after).toHaveProperty('providerRef')
    }
  )
})

describe('ACUSD to dollars', () => {
  it('locks the ACUSD, keeps it locked while the burn is on chain, then pays the dollars', async () => {
    const who = await holder(200_00n)
    const mint = await converted(who, { direction: 'mint', amount: '120' })
    await work()
    await advance(DELAY_SECONDS + 5)
    expect((await show(who, mint.id)).conversion.state).toBe('confirmed')
    const owed = await visibleTotal(who)

    const burn = await converted(who, { direction: 'burn', amount: '50.25' })
    expect(burn).toMatchObject({ from: 'ACUSD', to: 'USD', state: 'locked' })
    expect((await balancesOf(who)).ACUSD).toEqual({
      available: 69_750_000n,
      pending: 0n,
      locked: 50_250_000n,
    })
    expect(await visibleTotal(who)).toBe(owed)

    await work()
    expect((await show(who, burn.id)).conversion.state).toBe('submitted')
    expect((await balancesOf(who)).ACUSD.locked).toBe(50_250_000n)
    expect(await visibleTotal(who)).toBe(owed)

    await advance(DELAY_SECONDS + 5)
    expect((await show(who, burn.id)).conversion.state).toBe('confirmed')
    expect(await journalsOf(burn.id)).toEqual([
      'conversion.burn.locked',
      'conversion.burn.reserved',
      'conversion.burn.submitted',
      'conversion.burn.confirmed',
    ])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 130_25n, pending: 0n, locked: 0n },
      ACUSD: { available: 69_750_000n, pending: 0n, locked: 0n },
    })
    expect(await visibleTotal(who)).toBe(owed)
  })
})

describe('failures', () => {
  it.each(['mint', 'burn'] as const)(
    'a %s the issuer refuses at submit fails, with the lock undone',
    async (direction) => {
      const who = await holder(100_00n)
      if (direction === 'burn') {
        const mint = await converted(who, { direction: 'mint', amount: '50' })
        await work()
        await advance(DELAY_SECONDS + 5)
        expect((await show(who, mint.id)).conversion.state).toBe('confirmed')
      }
      const owed = await visibleTotal(who)

      const conversion = await converted(who, { direction, amount: '20.13' })
      expect(await visibleTotal(who)).toBe(owed)
      await work()
      const done = await show(who, conversion.id)
      expect(done.conversion).toMatchObject({
        state: 'failed',
        displayState: 'failed',
        reasonCode: 'ISSUER_REJECTED',
        reason: 'The issuer did not accept this conversion.',
      })
      expect(done.timeline.at(-1)).toMatchObject({
        state: 'failed',
        tone: 'failed',
      })
      expect(await journalsOf(conversion.id)).toEqual([
        `conversion.${direction}.locked`,
        `conversion.${direction}.locked.reverted`,
      ])
      expect(await visibleTotal(who)).toBe(owed)
    }
  )

  it.each(['mint', 'burn'] as const)(
    'a %s that fails on chain after it was accepted has every step undone',
    async (direction) => {
      const who = await holder(100_00n)
      if (direction === 'burn') {
        await converted(who, { direction: 'mint', amount: '50' })
        await work()
        await advance(DELAY_SECONDS + 5)
      }
      const before = await balancesOf(who)
      const owed = await visibleTotal(who)

      const conversion = await converted(who, { direction, amount: '20.66' })
      await work()
      expect((await show(who, conversion.id)).conversion.state).toBe(
        'submitted'
      )
      expect(await visibleTotal(who)).toBe(owed)

      await advance(DELAY_SECONDS + 5)
      expect((await show(who, conversion.id)).conversion).toMatchObject({
        state: 'failed',
        reasonCode: 'CHAIN_FAILED',
      })
      expect(await journalsOf(conversion.id)).toEqual([
        `conversion.${direction}.locked`,
        `conversion.${direction}.reserved`,
        `conversion.${direction}.submitted`,
        `conversion.${direction}.submitted.reverted`,
        `conversion.${direction}.reserved.reverted`,
        `conversion.${direction}.locked.reverted`,
      ])
      // As before, but an asset first touched by the failed steps now
      // shows, with zeros
      const none = { available: 0n, pending: 0n, locked: 0n }
      const after = await balancesOf(who)
      for (const code of ['USD', 'ACUSD']) {
        expect(after[code] ?? none, code).toEqual(before[code] ?? none)
      }
      expect(await visibleTotal(who)).toBe(owed)
    }
  )

  it('keeps the money locked while the issuer is down, and goes on once it is back', async () => {
    const real = mockIssuer()
    let calls = 0
    const flaky: IssuerPort = {
      ...real,
      mint: async (input) => {
        calls += 1
        if (calls === 1) {
          throw new ProviderError({
            code: PROVIDER_ERROR_CODES.unavailable,
            retryable: true,
            provider: 'issuer',
          })
        }
        return real.mint(input)
      },
    }
    issuerProvider.override(flaky)
    const who = await holder(100_00n)
    const owed = await visibleTotal(who)

    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    expect((await show(who, conversion.id)).conversion.state).toBe('locked')
    expect((await balancesOf(who)).USD.locked).toBe(30_00n)
    expect(await visibleTotal(who)).toBe(owed)

    // The outbox waits up to a second before the next attempt
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    await work()
    expect(calls).toBe(2)
    expect((await show(who, conversion.id)).conversion.state).toBe('submitted')
    await advance(DELAY_SECONDS + 5)
    expect((await show(who, conversion.id)).conversion.state).toBe('confirmed')
    expect(await visibleTotal(who)).toBe(owed)
  })
})

describe('a reason from the issuer that is not one of ours', () => {
  it('books a failure on chain under our code, with the issuer text in the detail', async () => {
    const real = mockIssuer()
    issuerProvider.override({
      ...real,
      status: async (ref) => ({
        ref,
        status: 'failed',
        reason: 'R-17 price limit',
      }),
    })
    const who = await holder(100_00n)
    const owed = await visibleTotal(who)
    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    await advance(5)
    expect((await show(who, conversion.id)).conversion).toMatchObject({
      state: 'failed',
      reasonCode: 'CHAIN_FAILED',
    })
    const [last] = await t.db
      .select({
        reason: stateTransitions.reason,
        detail: stateTransitions.detail,
      })
      .from(stateTransitions)
      .where(eq(stateTransitions.aggregateId, conversion.id))
      .orderBy(desc(stateTransitions.id))
      .limit(1)
    expect(last).toMatchObject({
      reason: 'CHAIN_FAILED',
      detail: expect.objectContaining({ providerReason: 'R-17 price limit' }),
    })
    expect(await visibleTotal(who)).toBe(owed)
  })
})

describe('reading one conversion', () => {
  it('reads the row and its moves at one moment, so the card never contradicts its timeline', async () => {
    const who = await holder(100_00n)
    // The mock issuer refuses an amount that ends in 13 cents
    const conversion = await converted(who, {
      direction: 'mint',
      amount: '20.13',
    })
    // The issuer refuses it after the row is read and before its moves are
    betweenReads.run = () =>
      withTx(t.db, (tx) =>
        submitConversion(tx, {
          id: 0n,
          eventId: crypto.randomUUID(),
          aggregateType: 'conversion',
          aggregateId: conversion.id,
          type: 'conversion.created',
          payload: { conversionId: conversion.id },
          attempt: 1,
          requeues: 0,
          createdAt: clock,
        })
      )
    const caught = await show(who, conversion.id)
    expect(betweenReads.run).toBeNull()
    expect(caught.conversion.displayState).toBe('in_progress')
    expect(caught.timeline.map((entry) => entry.tone)).not.toContain('failed')

    // The next read has both
    const after = await show(who, conversion.id)
    expect(after.conversion.state).toBe('failed')
    expect(after.timeline.at(-1)).toMatchObject({ tone: 'failed' })
    await work()
  })
})

describe('a step run again under another event', () => {
  it.each(['mint', 'burn'] as const)(
    'sends a %s to the issuer once, under a key of the conversion and the step',
    async (direction) => {
      const who = await holder(100_00n)
      if (direction === 'burn') {
        await converted(who, { direction: 'mint', amount: '50' })
        await work()
        await advance(DELAY_SECONDS + 5)
      }
      const real = mockIssuer()
      const keys: string[] = []
      issuerProvider.override({
        ...real,
        mint: (input) => {
          keys.push(input.key)
          return real.mint(input)
        },
        burn: (input) => {
          keys.push(input.key)
          return real.burn(input)
        },
      })
      const conversion = await converted(who, { direction, amount: '30' })
      const eventFor = (): OutboxEvent => ({
        id: 0n,
        eventId: crypto.randomUUID(),
        aggregateType: 'conversion',
        aggregateId: conversion.id,
        type: 'conversion.created',
        payload: { conversionId: conversion.id },
        attempt: 1,
        requeues: 0,
        createdAt: clock,
      })

      // A run that called the issuer and crashed before it committed,
      // then the same step under a new event, as a requeue would
      await expect(
        withTx(t.db, async (tx) => {
          await submitConversion(tx, eventFor())
          throw new Error('crashed after the call')
        })
      ).rejects.toThrow('crashed after the call')
      await withTx(t.db, (tx) => submitConversion(tx, eventFor()))
      expect(keys).toEqual([
        `${direction}:${conversion.id}`,
        `${direction}:${conversion.id}`,
      ])

      await work()
      await advance(DELAY_SECONDS + 5)
      expect((await show(who, conversion.id)).conversion.state).toBe(
        'confirmed'
      )
    }
  )
})

describe('a poll that died', () => {
  it('holds back every later poll of its conversion, and the next once it is requeued', async () => {
    // The drain logs each failed attempt, and these fail on purpose
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const real = mockIssuer()
    let down = true
    issuerProvider.override({
      ...real,
      status: async (ref, now) => {
        if (down) {
          throw new ProviderError({
            code: PROVIDER_ERROR_CODES.unavailable,
            retryable: true,
            provider: 'issuer',
          })
        }
        return real.status(ref, now)
      },
    })
    const who = await holder(100_00n)
    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    await advance(5)

    const eventsOf = () =>
      t.db
        .select({
          eventId: outboxEvents.eventId,
          type: outboxEvents.type,
          status: outboxEvents.status,
        })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, conversion.id))
        .orderBy(outboxEvents.id)
    // Its last attempt used up, as after an hour or two of failures
    const poll = (await eventsOf()).at(-1)!
    expect(poll.type).toBe('conversion.poll')
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.eventId, poll.eventId))

    // Thirty sweeps later there is still one poll, the dead one
    let last = await work()
    for (let sweep = 0; sweep < 30; sweep += 1) {
      clock = new Date(clock.getTime() + 60_000)
      last = await work()
    }
    expect(
      (await eventsOf()).map((event) => [event.type, event.status])
    ).toEqual([
      ['conversion.created', 'done'],
      ['conversion.poll', 'dead'],
    ])
    // The conversion it holds back is counted, as the other sweepers do
    expect(
      last.sweepers.find((sweeper) => sweeper.name === CONVERSION_SWEEPER)
    ).toMatchObject({ stuck: 1 })

    down = false
    await requeueDead(t.db, {
      eventId: poll.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await advance(DELAY_SECONDS)
    expect((await show(who, conversion.id)).conversion.state).toBe('confirmed')
  })
})

describe('a poll that is tried again', () => {
  it('is not counted as stuck while it is only waiting for its next try', async () => {
    // The drain logs the failed attempt, and it fails on purpose
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const real = mockIssuer()
    let failures = 0
    issuerProvider.override({
      ...real,
      status: async (ref, now) => {
        if (failures === 0) {
          failures += 1
          throw new ProviderError({
            code: PROVIDER_ERROR_CODES.unavailable,
            retryable: true,
            provider: 'issuer',
          })
        }
        return real.status(ref, now)
      },
    })
    const who = await holder(100_00n)
    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    await advance(5)
    expect(failures).toBe(1)

    // The failed poll waits for its next try, as after a longer outage
    const retrying = await t.db
      .update(outboxEvents)
      .set({ nextAttemptAt: sql`now() + interval '1 hour'` })
      .where(
        and(
          eq(outboxEvents.aggregateId, conversion.id),
          eq(outboxEvents.type, 'conversion.poll'),
          eq(outboxEvents.status, 'pending')
        )
      )
      .returning({ attempts: outboxEvents.attempts })
    expect(retrying).toEqual([{ attempts: 1 }])

    // Due for its next poll, and held back by one that will be tried again
    clock = new Date(clock.getTime() + 10 * 60_000)
    expect(
      (await work()).sweepers.find((each) => each.name === CONVERSION_SWEEPER)
    ).toMatchObject({ stuck: 0 })

    await t.db
      .update(outboxEvents)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(outboxEvents.aggregateId, conversion.id))
    await advance(DELAY_SECONDS)
    expect((await show(who, conversion.id)).conversion.state).toBe('confirmed')
  })
})

describe('an issuer that never finishes', () => {
  it('is asked about no longer than the maximum age, and counted as stuck from then on', async () => {
    const real = mockIssuer()
    issuerProvider.override({
      ...real,
      status: async (ref) => ({ ref, status: 'pending', reason: null }),
    })
    const who = await holder(100_00n)
    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    await advance(5)

    const pollsOf = async () =>
      (
        await t.db
          .select({ id: outboxEvents.id })
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.aggregateId, conversion.id),
              eq(outboxEvents.type, 'conversion.poll')
            )
          )
      ).length
    expect(await pollsOf()).toBeGreaterThan(0)
    expect(
      (await work()).sweepers.find((each) => each.name === CONVERSION_SWEEPER)
    ).toMatchObject({ stuck: 0 })

    // Past the age no more polls are queued, and every run counts it
    clock = new Date(clock.getTime() + CONVERSION_POLLING_MAX_AGE_MS + 60_000)
    await work()
    await work()
    const polls = await pollsOf()
    for (let run = 0; run < 5; run += 1) {
      clock = new Date(clock.getTime() + 60_000)
      const result = await work()
      expect(
        result.sweepers.find((each) => each.name === CONVERSION_SWEEPER)
      ).toMatchObject({ stuck: 1 })
    }
    expect(await pollsOf()).toBe(polls)

    // A person fixes what the issuer lacked, and sets the start of
    // polling back to now, as the runbook says: polling picks the
    // conversion up again and it confirms
    issuerProvider.override(real)
    await t.db
      .update(conversions)
      .set({ pollingSince: clock, nextAttemptAt: clock })
      .where(eq(conversions.id, conversion.id))
    await advance(DELAY_SECONDS)
    const shown = (await show(who, conversion.id)).conversion
    expect(shown.state).toBe('confirmed')
    // The date the customer sees, and the conversion's place in their
    // list, did not move
    expect(shown.createdAt).toBe(conversion.createdAt)
  })

  it('is asked about for the full age from when the issuer took it, however late that was', async () => {
    // The drain logs each failed attempt, and these fail on purpose
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const real = mockIssuer()
    let down = true
    issuerProvider.override({
      ...real,
      mint: async (input) => {
        if (down) {
          throw new ProviderError({
            code: PROVIDER_ERROR_CODES.unavailable,
            retryable: true,
            provider: 'issuer',
          })
        }
        return real.mint(input)
      },
    })
    const who = await holder(100_00n)
    const conversion = await converted(who, { direction: 'mint', amount: '30' })
    await work()
    expect((await show(who, conversion.id)).conversion.state).toBe('locked')

    // The issuer takes it most of a day after it was placed
    down = false
    clock = new Date(clock.getTime() + CONVERSION_POLLING_MAX_AGE_MS - 60_000)
    await t.db
      .update(outboxEvents)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(outboxEvents.aggregateId, conversion.id))
    await work()
    expect((await show(who, conversion.id)).conversion.state).toBe('submitted')

    // Past a day since it was placed, it is still asked about, and confirms
    clock = new Date(clock.getTime() + 5 * 60_000)
    await advance(DELAY_SECONDS)
    expect((await show(who, conversion.id)).conversion.state).toBe('confirmed')
  })
})

describe('the migration that gives conversions a start of polling', () => {
  it('starts the polling age of a conversion from before the column where it was placed', async () => {
    const who = await holder()
    const placedAt = new Date('2026-01-05T08:00:00.000Z')
    const [old] = await t.db
      .insert(conversions)
      .values({
        customerId: who.customer.id,
        direction: 'mint',
        usdAmount: 12_00n,
        state: 'confirmed',
        providerRef: 'ref_from_before',
        createdAt: placedAt,
      })
      .returning()
    expect(old.pollingSince).toBeNull()

    const statements = readFileSync(
      `${migrationsFolder}/0037_polish_conversion_polling_since_backfill.sql`,
      'utf8'
    ).split('--> statement-breakpoint')
    for (const statement of statements) await t.db.execute(sql.raw(statement))

    const [after] = await t.db
      .select()
      .from(conversions)
      .where(eq(conversions.id, old.id))
    expect(after.pollingSince).toEqual(placedAt)
    expect(after.createdAt).toEqual(placedAt)
  })
})

describe('refusals and replays', () => {
  it('refuses more than is available, in either direction, and keeps nothing', async () => {
    const who = await holder(10_00n)
    for (const direction of ['mint', 'burn'] as const) {
      const response = await convert(who, { direction, amount: '20' })
      expect(response.status).toBe(409)
      expect((await problemOf(response)).code).toBe(
        'CONVERSION_INSUFFICIENT_FUNDS'
      )
    }
    expect(
      await t.db
        .select()
        .from(conversions)
        .where(eq(conversions.customerId, who.customer.id))
    ).toEqual([])
    expect(await balancesOf(who)).toEqual({
      USD: { available: 10_00n, pending: 0n, locked: 0n },
    })
  })

  it('refuses an amount outside the limits or with too many decimals', async () => {
    const who = await holder(10_00n)
    for (const amount of ['0.99', '100000.01', '1.005', '-5', 'ten']) {
      const response = await convert(who, { direction: 'mint', amount })
      expect(response.status, amount).toBe(422)
      expect((await problemOf(response)).errors?.[0].path).toBe('amount')
    }
  })

  it('answers a replay of a conversion that failed since with 409, not the old 201', async () => {
    const who = await holder(100_00n)
    const key = crypto.randomUUID()
    const body = { direction: 'mint', amount: '20.13' } as const
    expect((await convert(who, body, key)).status).toBe(201)
    const early = await convert(who, body, key)
    expect(early.status).toBe(201)
    expect(early.headers.get('idempotent-replayed')).toBe('true')

    await work()
    const replay = await convert(who, body, key)
    expect(replay.status).toBe(409)
    expect((await problemOf(replay)).code).toBe('IDEMPOTENCY_RESOURCE_CLOSED')
  })

  it('answers a key that a record with another id holds as spent, from the index on the key', async () => {
    const who = await holder(100_00n)
    const body = { direction: 'mint', amount: '25' } as const
    expect((await convert(who, body, crypto.randomUUID())).status).toBe(201)
    // A record from before ids were made from the key
    const key = crypto.randomUUID()
    const mine = eq(conversions.customerId, who.customer.id)
    await t.db.update(conversions).set({ idempotencyKey: key }).where(mine)

    const again = await convert(who, body, key)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(
      await t.db.select({ id: conversions.id }).from(conversions).where(mine)
    ).toHaveLength(1)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('answers a key whose record was purged as spent, from the id of the conversion', async () => {
    const who = await holder(100_00n)
    const key = crypto.randomUUID()
    const body = { direction: 'mint', amount: '25' } as const
    expect((await convert(who, body, key)).status).toBe(201)
    // As the daily job does after 24 hours
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    const again = await convert(who, body, key)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(
      await t.db
        .select({ id: conversions.id })
        .from(conversions)
        .where(eq(conversions.customerId, who.customer.id))
    ).toHaveLength(1)

    await work()
    await advance(DELAY_SECONDS + 5)
  })

  it('makes one conversion and one lock of 20 requests sent at once with one key', async () => {
    const who = await holder(100_00n)
    const key = crypto.randomUUID()
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        convert(who, { direction: 'mint', amount: '40' }, key)
      )
    )
    for (const response of responses)
      expect([201, 409]).toContain(response.status)
    const rows = await t.db
      .select()
      .from(conversions)
      .where(eq(conversions.customerId, who.customer.id))
    expect(rows).toHaveLength(1)
    expect((await balancesOf(who)).USD.locked).toBe(40_00n)

    // Same key, other body
    const other = await convert(who, { direction: 'mint', amount: '41' }, key)
    expect(other.status).toBe(409)
    expect((await problemOf(other)).code).toBe('IDEMPOTENCY_CONFLICT')

    await work()
    await advance(DELAY_SECONDS + 5)
  })
})

describe('reading conversions', () => {
  it('lists the conversions of the customer, a page at a time, and nobody else', async () => {
    const who = await holder(100_00n)
    const other = await holder(100_00n)
    const first = await converted(who, { direction: 'mint', amount: '10' })
    clock = new Date(clock.getTime() + 1)
    const second = await converted(who, { direction: 'mint', amount: '11' })
    await converted(other, { direction: 'mint', amount: '12' })
    await work()
    await advance(DELAY_SECONDS + 5)

    const list = async (query: string) => {
      const response = await request(
        listConversionsRoute,
        'GET',
        `/api/v1/conversions${query}`,
        { cookie: who.cookie }
      )
      expect(response.status).toBe(200)
      return (await response.json()) as {
        conversions: ApiConversion[]
        nextCursor: string | null
      }
    }
    const page = await list('?limit=1')
    expect(page.conversions.map((c) => c.id)).toEqual([second.id])
    const next = await list(`?limit=1&cursor=${page.nextCursor}`)
    expect(next.conversions.map((c) => c.id)).toEqual([first.id])
    expect(next.nextCursor).toBeNull()

    // Times JavaScript reads and Postgres does not, in the old form of
    // the cursor and the new one, and a cursor of the orders list. The
    // crafted times used to answer 500.
    const refused = [
      ...[
        '-271821-04-20T00:00:00.000Z',
        '+275760-09-13T00:00:00.000Z',
        '0000-01-01T00:00:00.000Z',
      ].flatMap((at) => [
        `${at}|${crypto.randomUUID()}`,
        JSON.stringify(['conversions', at, crypto.randomUUID()]),
      ]),
      JSON.stringify(['orders', first.createdAt, first.id]),
    ]
    for (const text of refused) {
      const cursor = Buffer.from(text).toString('base64url')
      const crafted = await request(
        listConversionsRoute,
        'GET',
        `/api/v1/conversions?cursor=${cursor}`,
        { cookie: who.cookie }
      )
      expect(crafted.status).toBe(422)
      expect((await problemOf(crafted)).errors?.[0].path).toBe('cursor')
    }

    const response = await request(
      getConversionRoute,
      'GET',
      `/api/v1/conversions/${first.id}`,
      { cookie: other.cookie, params: { conversionId: first.id } }
    )
    expect(response.status).toBe(404)
  })
})
