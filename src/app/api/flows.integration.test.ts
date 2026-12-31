import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { components } from '~lib/api/schema.gen'
import type { ApprovedRequest } from '~server/auth/step-up-target'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { customers, outboxEvents } from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { getRouteRuntime, setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import {
  brokerProvider,
  type BrokerFill,
  type BrokerOrderStatus,
  type BrokerPort,
} from '~server/providers/broker'
import { WATCHED_COUNTERPARTIES } from '~server/providers/screening/mock'
import { coolOffHours } from '~server/transfers/destinations'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { customersBelowZero, heldBy } from '~test/setup/test-ledger'
import { ANSWERS } from '~test/support/onboarding'

import { POST as rejectHold } from './ops/v1/holds/[holdId]/reject/route'
import { POST as releaseHold } from './ops/v1/holds/[holdId]/release/route'
import { GET as getHold } from './ops/v1/holds/[holdId]/route'
import { GET as listHolds } from './ops/v1/holds/route'
import { GET as getConversion } from './v1/conversions/[conversionId]/route'
import { POST as createConversion } from './v1/conversions/route'
import { POST as createDeposit } from './v1/deposits/route'
import { POST as addDestination } from './v1/destinations/route'
import { GET as getOnboarding } from './v1/onboarding/route'
import { POST as chooseSandboxOutcome } from './v1/onboarding/sandbox/[reference]/route'
import { POST as submitOnboarding } from './v1/onboarding/submit/route'
import { GET as getOrder } from './v1/orders/[orderId]/route'
import { POST as placeOrder } from './v1/orders/route'
import { POST as verifyStepUp } from './v1/step-up/verify/route'
import { GET as getTransfer } from './v1/transfers/[transferId]/route'
import { POST as createWithdrawal } from './v1/withdrawals/route'

// One withdrawal across the flows, the way a customer and a member of
// staff drive it: through the routes, with real sessions and step-up,
// the real outbox and the real sweepers, and every provider a mock.
//
// A new customer is verified through onboarding, puts dollars in with
// a deposit, turns some into ACUSD and sends ACUSD to an address on
// the mock's watch list. Screening holds the send, and a reviewer in
// ops decides it: released, it goes out and settles; rejected, the
// money comes back. The app's clock is moved by hand.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type WireTransfer = components['schemas']['Transfer']
type WireConversion = components['schemas']['Conversion']
type HoldSummary = components['schemas']['HoldSummary']
type Hold = components['schemas']['Hold']

const handlers: Record<string, Handler> = {
  submitOnboarding,
  getOnboarding,
  chooseSandboxOutcome,
  createDeposit,
  createConversion,
  getConversion,
  addDestination,
  createWithdrawal,
  getTransfer,
  placeOrder,
  getOrder,
  listHolds,
  getHold,
  releaseHold,
  rejectHold,
  verifyStepUp,
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-03-02T09:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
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
  brokerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

/** Nothing out of balance, and no customer below zero. */
async function expectLedgerHealthy() {
  expect(await health(t.db)).toMatchObject({
    ok: true,
    assetImbalances: [],
    unbalancedJournals: [],
    balanceMismatches: [],
  })
  expect(await customersBelowZero(t)).toEqual([])
}

afterEach(expectLedgerHealthy)

const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000)
}

/** One run of background work: the outbox, then every sweeper. */
const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

interface Person {
  id: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[]): Promise<Person> {
  const totpSecret = `flows-test-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
  )
  return { id: user.id, totpSecret, cookie: await signIn(testAuth, user) }
}

interface CallOptions {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
}

function call(operationId: string, who: Person, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)
  if (!contract) throw new Error(`No contract named ${operationId}`)
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const search = options.query
    ? `?${new URLSearchParams(options.query).toString()}`
    : ''
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: who.cookie })
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${search}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

/** Calls a route and reads its answer, which must have the status given. */
async function expectCall<Body>(
  status: number,
  operationId: string,
  who: Person,
  options: CallOptions = {}
): Promise<Body> {
  const response = await call(operationId, who, options)
  const body = (await response.json()) as Body
  expect(response.status, JSON.stringify(body)).toBe(status)
  return body
}

/** Verifies for one request through the API, with the next code. */
async function verify(who: Person, scope: string, request: ApprovedRequest) {
  advance(30)
  await expectCall(200, 'verifyStepUp', who, {
    body: {
      scope,
      request,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
}

/** Runs background work and moves the clock until `done` holds. */
async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  what: string
): Promise<T> {
  for (let round = 0; round < 40; round += 1) {
    await work()
    const value = await read()
    if (done(value)) return value
    advance(10)
  }
  throw new Error(`${what} did not happen in 40 rounds`)
}

const transferOf = async (who: Person, transferId: string) =>
  (
    await expectCall<{ transfer: WireTransfer }>(200, 'getTransfer', who, {
      params: { transferId },
    })
  ).transfer

/** What a customer holds of an asset, in minor units, from the ledger. */
async function holding(customerId: string, code: 'USD' | 'ACUSD') {
  const balance = (await customerBalances(t.db, customerId)).find(
    (each) => each.asset.code === code
  )
  return {
    available: balance?.available ?? 0n,
    pending: balance?.pending ?? 0n,
    locked: balance?.locked ?? 0n,
  }
}

const WATCHED_ADDRESS = WATCHED_COUNTERPARTIES.find(
  (entry) => entry.kind === 'chain_address'
)!.reference

/** A customer verified through onboarding, with nothing in the account. */
async function verifiedCustomer() {
  const who = await person(['customer'])
  const customerId = (await customerOfUser(t.db, who.id))!.id

  // Onboarding: the answers, then the sandbox check, picked as approved
  await expectCall(200, 'submitOnboarding', who, { body: ANSWERS })
  await work()
  const { application } = await expectCall<{
    application: { checkUrl: string | null } | null
  }>(200, 'getOnboarding', who)
  const reference = application?.checkUrl?.split('/').at(-1)
  expect(reference).toBeTruthy()
  await expectCall(200, 'chooseSandboxOutcome', who, {
    params: { reference: reference! },
    body: { outcome: 'approve' },
  })
  await until(
    () => expectCall<{ status: string }>(200, 'getOnboarding', who),
    (view) => view.status === 'approved',
    'The approval'
  )
  const [record] = await t.db
    .select({ verifiedAt: customers.verifiedAt })
    .from(customers)
    .where(eq(customers.id, customerId))
  expect(record.verifiedAt).not.toBeNull()
  return { who, customerId }
}

/** Dollars in from a linked account, settled, and free to leave. */
async function depositOf(who: Person, customerId: string, amount: string) {
  const before = (await holding(customerId, 'USD')).available
  // Dollars in, from a linked account
  const { transfer: deposit } = await expectCall<{ transfer: WireTransfer }>(
    201,
    'createDeposit',
    who,
    { body: { amount, fundingSourceId: 'fs_demo_checking' } }
  )
  await until(
    () => transferOf(who, deposit.id),
    (transfer) => transfer.state === 'completed',
    'The deposit'
  )
  expect((await holding(customerId, 'USD')).available).toBeGreaterThan(before)
  // The bank can take it back, so it stays for some days (docs/limits.md)
  advance(getRouteRuntime().depositHoldDays * 24 * 3600)
}

/**
 * A customer verified through onboarding, with 500 dollars deposited,
 * 200 of them turned into ACUSD, and an address on the mock's watch
 * list past its cool-off.
 */
async function fundedCustomer() {
  const { who, customerId } = await verifiedCustomer()
  await depositOf(who, customerId, '500.00')
  expect(await holding(customerId, 'USD')).toEqual({
    available: 500_00n,
    pending: 0n,
    locked: 0n,
  })

  // Some of them turned into ACUSD
  const { conversion } = await expectCall<{ conversion: WireConversion }>(
    201,
    'createConversion',
    who,
    { body: { direction: 'mint', amount: '200.00' } }
  )
  await until(
    async () =>
      (
        await expectCall<{ conversion: WireConversion }>(
          200,
          'getConversion',
          who,
          { params: { conversionId: conversion.id } }
        )
      ).conversion,
    (each) => each.state === 'confirmed',
    'The mint'
  )
  expect(await holding(customerId, 'ACUSD')).toEqual({
    available: 200_000000n,
    pending: 0n,
    locked: 0n,
  })

  // An address on the watch list, usable once its cool-off has passed
  const wallet = {
    body: {
      label: 'Watched wallet',
      address: WATCHED_ADDRESS,
      // An account at a provider that takes the Travel Rule details
      details: {
        heldBy: 'provider',
        providerId: 'harbor_demo_exchange',
        recipient: 'self',
      },
    },
  }
  await verify(who, 'destination:add', wallet)
  const { destination } = await expectCall<{ destination: { id: string } }>(
    201,
    'addDestination',
    who,
    wallet
  )
  advance((coolOffHours() + 1) * 3600)

  await expectLedgerHealthy()
  return { who, customerId, destinationId: destination.id }
}

/** Sends ACUSD to the address, and waits for screening to hold it. */
async function heldSend(
  funded: Awaited<ReturnType<typeof fundedCustomer>>,
  amount: string
) {
  const { who, destinationId } = funded
  const send = { body: { amount, destinationId } }
  await verify(who, 'withdrawal:create', send)
  const { transfer } = await expectCall<{ transfer: WireTransfer }>(
    201,
    'createWithdrawal',
    who,
    send
  )
  const held = await until(
    () => transferOf(who, transfer.id),
    (each) => each.state === 'in_review',
    'The hold'
  )
  // The customer is told it is in review, and nothing about why
  expect(JSON.stringify(held)).not.toMatch(/SCREENING|watch list/i)
  return held
}

/** The one decision event of a transfer, as the outbox holds it. */
async function decisionOf(transferId: string) {
  const events = await t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateId, transferId),
        eq(outboxEvents.type, 'transfer.screening.decided')
      )
    )
  expect(events).toHaveLength(1)
  return events[0]
}

/** The open hold of a transfer, as ops sees it. */
async function holdOf(reviewer: Person, transferId: string): Promise<Hold> {
  const { holds } = await expectCall<{ holds: HoldSummary[] }>(
    200,
    'listHolds',
    reviewer,
    { query: { state: 'open' } }
  )
  const summary = holds.find((hold) => hold.subject.id === transferId)
  expect(summary).toMatchObject({
    subject: { type: 'transfer', id: transferId },
    direction: 'out',
    asset: 'ACUSD',
    counterparty: { kind: 'chain_address' },
  })
  const hold = await expectCall<Hold>(200, 'getHold', reviewer, {
    params: { holdId: summary!.id },
  })
  // Held by the provider, for the address on its watch list
  expect(hold).toMatchObject({
    state: 'open',
    reason: 'SCREENING_COUNTERPARTY_WATCHED',
  })
  return hold
}

const SHARE = 1_000_000n

/** A broker that answers every order with one fill at a set price. */
function fillingBroker(price: bigint): BrokerPort {
  const report = (ref: string, status: BrokerOrderStatus) => ({
    ref,
    status,
    fills: [
      {
        fillId: `fill-${ref}`,
        quantity: SHARE,
        price,
        executedAt: new Date(clock.getTime() - 1000),
        settlesAt: new Date(clock.getTime() - 1000),
      } satisfies BrokerFill,
    ],
    reason: null,
  })
  return {
    placeOrder: async ({ orderId }) => ({ ref: `scripted:${orderId}` }),
    getOrder: async (ref) => report(ref, 'filled'),
    findOrder: async () => null,
    cancelOrder: async ({ ref }) => report(ref, 'cancelled'),
  }
}

type WireOrder = components['schemas']['Order']

/** Places a limit order for one ACME and waits for it to fill. */
async function tradeOne(who: Person, side: 'buy' | 'sell', price: string) {
  const { order } = await expectCall<{ order: WireOrder }>(
    201,
    'placeOrder',
    who,
    {
      body: {
        symbol: 'ACME',
        side,
        type: 'limit',
        quantity: '1',
        limitPrice: price,
      },
    }
  )
  await until(
    async () =>
      (
        await expectCall<{ order: WireOrder }>(200, 'getOrder', who, {
          params: { orderId: order.id },
        })
      ).order,
    (each) => each.state === 'filled',
    'The fill'
  )
}

/** Every customer's locked balance that is not zero, in every asset. */
const lockedAnywhere = async () =>
  (await heldBy(t, 'customer')).filter(
    ({ bucket, amount }) => bucket === 'locked' && amount !== 0n
  )

// First in the file on purpose: the bank starts empty, so a withdrawal that
// only the trading gain covers meets the bank's floor if cash is not settled.
describe('a gain from trading, across onboarding, deposits, orders and withdrawals', () => {
  it('can be withdrawn: deposit 100, buy at 100, sell at 150, withdraw 150.00', async () => {
    const { who, customerId } = await verifiedCustomer()
    await depositOf(who, customerId, '100.00')

    brokerProvider.override(fillingBroker(100_0000n))
    await tradeOne(who, 'buy', '100.00')
    brokerProvider.override(fillingBroker(150_0000n))
    await tradeOne(who, 'sell', '150.00')
    expect(await holding(customerId, 'USD')).toEqual({
      available: 150_00n,
      pending: 0n,
      locked: 0n,
    })

    const withdrawal = {
      body: { amount: '150.00', fundingSourceId: 'fs_demo_checking' },
    }
    await verify(who, 'withdrawal:create', withdrawal)
    const { transfer } = await expectCall<{ transfer: WireTransfer }>(
      201,
      'createWithdrawal',
      who,
      withdrawal
    )
    const done = await until(
      () => transferOf(who, transfer.id),
      (each) => each.final,
      'The withdrawal'
    )

    expect(done).toMatchObject({ state: 'completed', failureCode: null })
    expect(await holding(customerId, 'USD')).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await lockedAnywhere()).toEqual([])
    // Nothing is left owed between the platform and its broker or bank
    const left = (await heldBy(t, 'platform')).filter(({ code }) =>
      ['plat:clearing', 'plat:bank'].includes(code)
    )
    expect(left).not.toEqual([])
    expect(left.every((row) => row.amount === 0n)).toBe(true)
    // The afterEach check says the ledger is healthy
  })
})

describe('a send of ACUSD to a watched address, across onboarding, transfers, conversion and holds', () => {
  it('waits for a reviewer, goes out once released with a fresh code, and settles', async () => {
    const funded = await fundedCustomer()
    const transfer = await heldSend(funded, '50.00')
    expect(await holding(funded.customerId, 'ACUSD')).toEqual({
      available: 150_000000n,
      pending: 0n,
      locked: 50_000000n,
    })

    const reviewer = await person(['ops_reviewer'])
    const hold = await holdOf(reviewer, transfer.id)
    // A release is behind step-up: refused until the reviewer verifies
    const request = {
      params: { holdId: hold.id },
      body: { expectedVersion: hold.version, note: 'CHECKED_WITH_CUSTOMER' },
    }
    const refused = await call('releaseHold', reviewer, request)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:hold:release',
    })
    await verify(reviewer, 'ops:hold:release', request)
    const released = await expectCall<Hold>(
      200,
      'releaseHold',
      reviewer,
      request
    )
    expect(released).toMatchObject({ state: 'released' })

    const settled = await until(
      () => transferOf(funded.who, transfer.id),
      (each) => each.state === 'completed',
      'The send'
    )
    expect(settled).toMatchObject({ final: true, failureCode: null })
    expect(await decisionOf(transfer.id)).toMatchObject({
      status: 'done',
      payload: { holdId: hold.id, resolution: 'released' },
    })
    expect(await holding(funded.customerId, 'ACUSD')).toEqual({
      available: 150_000000n,
      pending: 0n,
      locked: 0n,
    })
    expect(await holding(funded.customerId, 'USD')).toEqual({
      available: 300_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('ends with the money back once a reviewer rejects it', async () => {
    const funded = await fundedCustomer()
    const transfer = await heldSend(funded, '30.00')
    expect(await holding(funded.customerId, 'ACUSD')).toMatchObject({
      available: 170_000000n,
      locked: 30_000000n,
    })

    const reviewer = await person(['ops_reviewer'])
    const hold = await holdOf(reviewer, transfer.id)
    const rejected = await expectCall<Hold>(200, 'rejectHold', reviewer, {
      params: { holdId: hold.id },
      body: {
        expectedVersion: hold.version,
        note: 'COUNTERPARTY_NOT_VERIFIED',
      },
    })
    expect(rejected).toMatchObject({ state: 'rejected' })

    const failed = await until(
      () => transferOf(funded.who, transfer.id),
      (each) => each.final,
      'The refusal'
    )
    // Told as a plain failure, with nothing about the watch list
    expect(failed).toMatchObject({ state: 'failed', final: true })
    expect(failed.failureCode).toBe('NOT_COMPLETED')
    // The customer's own label for the address is theirs to name
    const told = JSON.stringify({ ...failed, destination: null })
    expect(told).not.toMatch(
      /reason|hold|provider|screening|watch|sanction|match/i
    )
    expect(await decisionOf(transfer.id)).toMatchObject({
      status: 'done',
      payload: { holdId: hold.id, resolution: 'rejected' },
    })
    expect(await holding(funded.customerId, 'ACUSD')).toEqual({
      available: 200_000000n,
      pending: 0n,
      locked: 0n,
    })
  })
})
