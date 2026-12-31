import { and, eq, sql } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { Permission } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import {
  auditLog,
  ledgerJournals,
  mockProviderRecords,
  orders,
  outboxEvents,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import { encodeOpsOrderCursor, opsOrderView } from '~server/orders/ops-read'
import { placeOrder } from '~server/orders/place'
import type { Order } from '~server/orders/store'
import { orderSweeper } from '~server/orders/sweeper'
import { append } from '~server/outbox/append'
import { requeueDead } from '~server/outbox/requeue'
import { requestOrderCancel } from '~server/orders/cancel'
import {
  brokerProvider,
  createMockBroker,
  type BrokerOrder,
  type BrokerOrderStatus,
  type BrokerPort,
} from '~server/providers/broker'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { timelineOf } from '~server/transitions'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
  sessionOf,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { placeTestOrder } from '~test/setup/test-orders'
import { giveGrant } from '~test/setup/test-step-up'

import { POST as cancelOrderAtBroker } from './[orderId]/cancel-at-broker/route'
import { GET as getOpsOrder } from './[orderId]/route'
import { GET as listOpsOrders } from './route'

// The answer of the broker is taken in as it is, unless a test makes
// taking it in fail, once
const applying = vi.hoisted(() => ({ fail: null as Error | null }))
vi.mock('~server/orders/progress', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/orders/progress')>()
  return {
    ...actual,
    applyBrokerOrder: async (
      ...args: Parameters<typeof actual.applyBrokerOrder>
    ) => {
      const failure = applying.fail
      applying.fail = null
      if (failure) throw failure
      return actual.applyBrokerOrder(...args)
    },
  }
})

// The order routes of the ops console, called the way Next.js calls
// them, on a real database, with real sessions and real step-up, and
// the mock broker behind a counter of the cancels it is sent.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type OpsOrder = components['schemas']['OpsOrder']
type OpsOrderSummary = components['schemas']['OpsOrderSummary']

const handlers: Record<string, Handler> = {
  listOpsOrders,
  getOpsOrder,
  cancelOrderAtBroker,
}

const DELAY_SECONDS = 20

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-04-01T09:00:00.000Z')

/** The keys of every cancel the broker was sent. */
let cancels: string[] = []

/** The mock broker, with every cancel counted on its way in. */
function countingBroker(inner: BrokerPort = mockBroker()): BrokerPort {
  return {
    placeOrder: (input) => inner.placeOrder(input),
    getOrder: (ref, now) => inner.getOrder(ref, now),
    findOrder: (key, now) => inner.findOrder(key, now),
    cancelOrder: (input) => {
      cancels.push(input.key)
      return inner.cancelOrder(input)
    },
  }
}

const mockBroker = () => createMockBroker({ delaySeconds: () => DELAY_SECONDS })

/**
 * A broker that answers every cancel and every question with a status
 * of the test's, and no fills, and counts what it was asked.
 */
function answeringBroker(status: {
  cancel: BrokerOrderStatus
  get: BrokerOrderStatus
}): BrokerPort & { asked: { cancel: number; get: number } } {
  const asked = { cancel: 0, get: 0 }
  const report = (ref: string, of: BrokerOrderStatus): BrokerOrder => ({
    ref,
    status: of,
    fills: [],
    reason: null,
  })
  return {
    asked,
    placeOrder: (input) => mockBroker().placeOrder(input),
    getOrder: async (ref) => {
      asked.get += 1
      return report(ref, status.get)
    },
    findOrder: (key, now) => mockBroker().findOrder(key, now),
    cancelOrder: async ({ ref, key }) => {
      asked.cancel += 1
      cancels.push(key)
      return report(ref, status.cancel)
    },
  }
}

function useRuntime(db: TestDb, auth: TestAuth) {
  setRouteRuntime({
    databaseConfigured: true,
    db: db.db,
    auth: auth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
}

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  useRuntime(t, testAuth)
})

afterAll(async () => {
  brokerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  cancels = []
  brokerProvider.override(countingBroker())
})

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = [], auth = testAuth, db = t) {
  const totpSecret = `ops-orders-test-${crypto.randomUUID()}`
  const user = await createTestUser(auth, db, { totpSecret })
  if (roles.length > 0) {
    await withTx(db.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return {
    id: user.id,
    name: user.name,
    totpSecret,
    cookie: await signIn(auth, user),
  } satisfies Person
}

interface CallOptions {
  cookie?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  key?: string
}

function call(operationId: string, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)
  if (!contract) throw new Error(`No contract named ${operationId}`)
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const search = options.query
    ? `?${new URLSearchParams(options.query).toString()}`
    : ''
  const headers = new Headers({ origin: TEST_ORIGIN })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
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

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

const cancelOf = (order: Order) => ({
  params: { orderId: order.id },
  body: { expectedVersion: order.version, note: 'BROKER_NO_FINAL_ANSWER' },
})

/** A code for ending one order, as the step-up route gives it. */
const verify = async (who: Person, order: Order) =>
  giveGrant(t.db, {
    ...(await sessionOf(testAuth, who)),
    now: clock,
    scope: 'ops:order:resolve',
    request: cancelOf(order),
  })

/** Asks to end an order, with whatever codes the person has given. */
const ask = (who: Person, order: Order, options: CallOptions = {}) =>
  call('cancelOrderAtBroker', {
    cookie: who.cookie,
    ...cancelOf(order),
    ...options,
  })

/** Asks to end an order, after a code for it. */
async function cancel(who: Person, order: Order, options?: CallOptions) {
  await verify(who, order)
  return ask(who, order, options)
}

const stuckOrder = (options: { price?: 'never' | 'fills' } = {}) =>
  placeTestOrder(t, { now: clock, ...options })

const findOrder = async (id: string) =>
  (await t.db.select().from(orders).where(eq(orders.id, id)))[0]

const auditOf = (order: Order) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(eq(auditLog.entityType, 'order'), eq(auditLog.entityId, order.id))
    )
    .orderBy(auditLog.id)

const opsRowsOf = async (order: Order) =>
  (await auditOf(order)).filter(
    (row) => row.action === 'orders.order.broker_cancel_sent'
  )

/** What the mock broker keeps of the order: when it was asked to cancel. */
async function brokerRecordOf(order: Order) {
  const [row] = await t.db
    .select()
    .from(mockProviderRecords)
    .where(
      and(
        eq(mockProviderRecords.kind, 'broker'),
        eq(mockProviderRecords.reference, order.providerRef!)
      )
    )
  return row
}

async function balancesOf(customerId: string) {
  const rows = await customerBalances(t.db, customerId)
  return Object.fromEntries(
    rows.map((row) => [
      row.asset.code,
      { available: row.available, locked: row.locked },
    ])
  )
}

describe('every role against every order route', () => {
  // What each caller gets, spelled out. A change to who may do what has
  // to change this table too.
  const expected: Record<string, Record<Role | 'no role', number>> = {
    listOpsOrders: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    getOpsOrder: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    // With a fresh grant for the scope, so step-up is not the answer
    cancelOrderAtBroker: {
      customer: 403,
      ops_reviewer: 403,
      ops_admin: 200,
      auditor: 403,
      'no role': 403,
    },
  }
  const rows = Object.keys(expected).flatMap((operationId) =>
    [...ROLES, 'no role' as const].map(
      (role) => [operationId, role, expected[operationId][role]] as const
    )
  )

  it('covers every order route of the console', () => {
    expect(Object.keys(expected).sort()).toEqual(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/orders'))
        .map((contract) => contract.operationId)
        .sort()
    )
  })

  it.each(rows)('%s as %s: %i', async (operationId, role, status) => {
    const caller = await person(role === 'no role' ? [] : [role])
    const writes = operationId === 'cancelOrderAtBroker'
    const order = await stuckOrder()

    const response = writes
      ? await cancel(caller, order)
      : await call(operationId, {
          cookie: caller.cookie,
          params: { orderId: order.id },
        })

    expect(response.status).toBe(status)
    if (status === 403) {
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
    }
    if (!writes || status !== 200) {
      expect((await findOrder(order.id)).state).toBe('submitted')
      expect(cancels).toEqual([])
    }
  })
})

describe('POST /api/ops/v1/orders/{orderId}/cancel-at-broker', () => {
  it('cancels an order the broker still holds, and gives the whole lock back', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const before = await balancesOf(order.customerId)
    expect(before.USD.locked).toBe(order.lockedAmount)

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsOrder
    expect(body).toMatchObject({
      id: order.id,
      state: 'cancelled',
      reasonCode: null,
      filledQuantity: '0.000000',
      stuck: null,
      actions: {
        cancelAtBroker: { allowed: false, reason: 'ORDER_NOT_OPEN' },
      },
    })
    expect(body.version).toBeGreaterThan(order.version)
    expect(cancels).toEqual([`order-cancel:${order.id}`])

    // Every dollar it locked is free again, and the ledger balances
    expect(await balancesOf(order.customerId)).toEqual({
      USD: { available: before.USD.available + order.lockedAmount, locked: 0n },
    })
    expect(await health(t.db)).toMatchObject({ ok: true })

    const moves = await timelineOf(t.db, 'order', order.id)
    expect(moves.at(-1)).toMatchObject({
      fromState: 'submitted',
      toState: 'cancelled',
      reason: null,
    })
    expect(body.timeline.at(-1)).toMatchObject({
      state: 'cancelled',
      title: 'Cancelled',
      tone: 'done',
    })

    // The move the broker's answer made, and the person's row, once each
    const audit = await auditOf(order)
    expect(audit.map((row) => row.action).slice(-2)).toEqual([
      'orders.order.cancelled',
      'orders.order.broker_cancel_sent',
    ])
    expect(await opsRowsOf(order)).toHaveLength(1)
    expect(audit.at(-1)).toMatchObject({
      severity: 'high',
      trigger: 'api',
      actorType: 'operator',
      actorId: admin.id,
      requestId: response.headers.get('x-request-id'),
      before: { state: 'submitted', version: order.version },
      after: {
        state: 'cancelled',
        note: 'BROKER_NO_FINAL_ANSWER',
        customerId: order.customerId,
      },
    })
    // The detail's trail shows the note to a role that reads the log
    expect(body.auditTrail?.entries.at(-1)).toMatchObject({
      action: 'orders.order.broker_cancel_sent',
      actor: { type: 'operator', id: admin.id, name: admin.name },
      changes: expect.arrayContaining([
        expect.objectContaining({
          field: 'note',
          after: 'BROKER_NO_FINAL_ANSWER',
        }),
      ]),
    })
    // No new outbox event: the request did the step itself
    const events = await t.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateType, 'order'),
          eq(outboxEvents.aggregateId, order.id)
        )
      )
    expect(events.map((event) => event.type)).toEqual(['order.created'])
  })

  it('asks the broker for nothing while the customer is busy, so "nothing was done" is true', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    let letGo = () => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    let isHeld = () => {}
    const locked = new Promise<void>((resolve) => (isHeld = resolve))
    const handOver = withTx(t.db, async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM customers WHERE id = ${order.customerId} FOR UPDATE`
      )
      isHeld()
      await held
    })
    await locked
    const response = await cancel(admin, order)
    letGo()
    await handOver
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'RECORD_BUSY' })
    expect(cancels).toEqual([])
  })

  it('applies the fill of an order the broker already filled, and does not cancel it', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder({ price: 'fills' })
    // The broker acts after its delay
    clock = new Date(clock.getTime() + 30_000)
    const before = await balancesOf(order.customerId)

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsOrder
    expect(body).toMatchObject({
      state: 'filled',
      filledQuantity: '1.000000',
      reasonCode: null,
    })
    expect(body.fills).toHaveLength(1)
    // The broker was asked under the cancel's key, and had nothing to stop
    expect(cancels).toEqual([`order-cancel:${order.id}`])
    expect((await brokerRecordOf(order)).data.cancelledAt).toBeNull()

    const cost = BigInt(body.filledAmount.replace('.', ''))
    expect(await balancesOf(order.customerId)).toEqual({
      USD: {
        available: before.USD.available + order.lockedAmount - cost,
        locked: 0n,
      },
      NOVA: { available: 1_000_000n, locked: 0n },
    })
    expect(await health(t.db)).toMatchObject({ ok: true })

    // The fill's journals are among the order's postings
    const kinds = (body.postings ?? []).map((posting) => posting.kind)
    expect(kinds).toEqual(
      expect.arrayContaining([
        'trade.buy.locked',
        'trade.buy.filled',
        'trade.settled',
      ])
    )
    expect(
      (body.postings ?? []).find(
        (posting) => posting.kind === 'trade.buy.filled'
      )?.reference
    ).toBe(body.fills[0].id)
  })

  it('runs a repeated request once, and sends the broker no second cancel', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const key = crypto.randomUUID()

    const first = await cancel(admin, order, { key })
    const record = await brokerRecordOf(order)
    clock = new Date(clock.getTime() + 60_000)
    const again = await ask(admin, order, { key })

    expect(first.status).toBe(200)
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(cancels).toEqual([`order-cancel:${order.id}`])
    // The mock's own record of the cancel is as the first request left it
    const after = await brokerRecordOf(order)
    expect(after.data.cancelledAt).toBe(record.data.cancelledAt)
    expect(after.updatedAt).toEqual(record.updatedAt)
    expect(await opsRowsOf(order)).toHaveLength(1)
  })

  it('takes a cancel the broker already has as the same cancel, by its key', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    // A broker that answers a key it has seen with its first answer, as
    // a real one does, and sends a new key on to the mock
    const inner = mockBroker()
    const answers = new Map<string, BrokerOrder>()
    let sentOn = 0
    brokerProvider.override({
      ...inner,
      cancelOrder: async (input) => {
        cancels.push(input.key)
        const known = answers.get(input.key)
        if (known) return known
        sentOn += 1
        const answer = await inner.cancelOrder(input)
        answers.set(input.key, answer)
        return answer
      },
    })
    // An earlier cancel reached the broker, and its answer was never
    // taken in here: the handler died after the call
    await brokerProvider.get().cancelOrder({
      ref: order.providerRef!,
      key: `order-cancel:${order.id}`,
      now: clock,
    })
    const taken = (await brokerRecordOf(order)).data.cancelledAt
    clock = new Date(clock.getTime() + 60_000)

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    expect(((await response.json()) as OpsOrder).state).toBe('cancelled')
    // Under the same key, so the broker answered from what it had
    expect(cancels).toEqual([
      `order-cancel:${order.id}`,
      `order-cancel:${order.id}`,
    ])
    expect(sentOn).toBe(1)
    expect((await brokerRecordOf(order)).data.cancelledAt).toBe(taken)
  })

  it('keeps the reason of a customer who asked to cancel first', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    // The customer asked, and the event that tells the broker died
    await withTx(t.db, (tx) =>
      requestOrderCancel(tx, {
        customerId: order.customerId,
        orderId: order.id,
        now: clock,
        actor: { type: 'user', id: 'someone' },
        trigger: 'api',
      })
    )
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(
        and(
          eq(outboxEvents.aggregateId, order.id),
          eq(outboxEvents.type, 'order.cancel_requested')
        )
      )

    const response = await cancel(admin, await findOrder(order.id))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      state: 'cancelled',
      reasonCode: 'CANCELLED_BY_CUSTOMER',
      cancelRequested: true,
    })
    expect(cancels).toEqual([`order-cancel:${order.id}`])
  })

  it('asks where the order stands when the broker answers the cancel as still open', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const broker = answeringBroker({ cancel: 'accepted', get: 'accepted' })
    brokerProvider.override(broker)

    const response = await cancel(admin, order)

    // Nothing ended, and the person can press again later
    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsOrder
    expect(body).toMatchObject({
      state: 'submitted',
      actions: { cancelAtBroker: { allowed: true } },
    })
    expect(broker.asked).toEqual({ cancel: 1, get: 1 })
    expect(await opsRowsOf(order)).toHaveLength(1)
    expect((await balancesOf(order.customerId)).USD.locked).toBe(
      order.lockedAmount
    )
  })

  it('takes in where the order stands when the answer to the cancel is an old one', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const broker = answeringBroker({ cancel: 'accepted', get: 'cancelled' })
    brokerProvider.override(broker)

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    expect(((await response.json()) as OpsOrder).state).toBe('cancelled')
    expect(broker.asked).toEqual({ cancel: 1, get: 1 })
    expect((await balancesOf(order.customerId)).USD.locked).toBe(0n)
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it('takes in two answers as one, with the fill both of them name', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const report = (status: BrokerOrderStatus) => async () => ({
      ref: order.providerRef!,
      status,
      fills: [
        {
          fillId: 'exec-1',
          quantity: 400_000n,
          price: order.worstPrice,
          executedAt: clock,
          settlesAt: clock,
        },
      ],
      reason: null,
    })
    brokerProvider.override({
      ...mockBroker(),
      cancelOrder: report('partially_filled'),
      getOrder: report('cancelled'),
    })

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsOrder
    expect(body).toMatchObject({
      state: 'cancelled',
      filledQuantity: '0.400000',
    })
    expect(body.fills).toHaveLength(1)
    // One move and one post, not a partial fill and then an end
    expect(body.timeline.map((step) => step.state)).toEqual([
      'created',
      'submitted',
      'cancelled',
    ])
    expect((body.postings ?? []).map((posting) => posting.kind)).toEqual([
      'trade.buy.locked',
      'trade.buy.filled',
      'trade.settled',
      'trade.buy.released',
    ])
    expect((await balancesOf(order.customerId)).USD.locked).toBe(0n)
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it.each([
    // The later answer ends the order, and has lost the fill
    { later: 'cancelled', state: 'cancelled', released: true },
    { later: 'expired', state: 'expired', released: true },
    { later: 'accepted', state: 'partially_filled', released: false },
  ] as const)(
    'keeps a fill the first answer has and a later $later one leaves out',
    async ({ later, state, released }) => {
      const admin = await person(['ops_admin'])
      const order = await stuckOrder()
      const fill = {
        fillId: 'exec-1',
        quantity: 400_000n,
        price: order.worstPrice,
        executedAt: clock,
        settlesAt: clock,
      }
      const answer = { ref: order.providerRef!, reason: null }
      brokerProvider.override({
        ...mockBroker(),
        cancelOrder: async () => ({
          ...answer,
          status: 'partially_filled',
          fills: [fill],
        }),
        getOrder: async () => ({ ...answer, status: later, fills: [] }),
      })

      const response = await cancel(admin, order)

      expect(response.status).toBe(200)
      const body = (await response.json()) as OpsOrder
      expect(body).toMatchObject({ state, filledQuantity: '0.400000' })
      expect(body.fills).toHaveLength(1)
      // The shares were bought, so their dollars do not come back
      const after = await findOrder(order.id)
      expect(after.filledAmount).toBeGreaterThan(0n)
      expect((await balancesOf(order.customerId)).USD.locked).toBe(
        released ? 0n : order.lockedAmount - after.filledAmount
      )
      expect(await health(t.db)).toMatchObject({ ok: true })
    }
  )

  it('does not ask again when the answer to the cancel is final', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const broker = answeringBroker({ cancel: 'cancelled', get: 'accepted' })
    brokerProvider.override(broker)

    expect((await cancel(admin, order)).status).toBe(200)
    expect(broker.asked).toEqual({ cancel: 1, get: 0 })
  })

  it('answers 503 for a broker call cut off by its deadline, and changes nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    brokerProvider.override({
      ...mockBroker(),
      // A broker that never answers
      cancelOrder: () => new Promise<BrokerOrder>(() => {}),
    })

    const response = await cancel(admin, order)

    expect(response.status).toBe(503)
    expect((await problemOf(response)).code).toBe('ORDER_BROKER_UNAVAILABLE')
    expect(await findOrder(order.id)).toMatchObject({
      state: 'submitted',
      version: order.version,
    })
    expect(await opsRowsOf(order)).toEqual([])
    vi.restoreAllMocks()
  }, 20_000)

  it.each([
    [
      'a lost database connection',
      Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' }),
      503,
      'SERVICE_UNAVAILABLE',
    ],
    [
      'a bug',
      new Error('The broker filled more than asked for'),
      500,
      'INTERNAL_ERROR',
    ],
  ])(
    'answers %s while taking in the answer as ours, not as the broker',
    async (_, failure, status, code) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const admin = await person(['ops_admin'])
      const order = await stuckOrder()
      applying.fail = failure

      const response = await cancel(admin, order)

      expect(response.status).toBe(status)
      expect((await problemOf(response)).code).toBe(code)
      expect((await findOrder(order.id)).state).toBe('submitted')
      vi.restoreAllMocks()
    }
  )

  it('ends an order a dead event holds back before its age, and the event finds it ended', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const admin = await person(['ops_admin'])
    const order = await placeTestOrder(t, { now: clock, stuck: false })
    // A poll that died: the sweeper leaves the order alone from now on
    const { eventId } = await append(t.db, {
      aggregateType: 'order',
      aggregateId: order.id,
      type: 'order.poll',
      key: 'attempt:1',
      payload: { orderId: order.id, attempt: 1 },
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))

    const read = (await (
      await call('getOpsOrder', {
        cookie: admin.cookie,
        params: { orderId: order.id },
      })
    ).json()) as OpsOrder
    expect(read.actions.cancelAtBroker).toEqual({ allowed: true })

    const response = await cancel(admin, order)

    expect(response.status).toBe(200)
    expect(((await response.json()) as OpsOrder).state).toBe('cancelled')
    const journals = await t.db
      .select({ id: ledgerJournals.id })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, order.id))

    // Requeued later, the dead poll finds the order ended and does nothing
    await requeueDead(t.db, {
      eventId,
      actor: { type: 'operator', id: admin.id },
    })
    await runBackgroundWork(t.db, {
      budgetMs: 10_000,
      workerId: `test:${crypto.randomUUID()}`,
      now: () => clock,
    })
    const [event] = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, eventId))
    expect(event.status).toBe('done')
    expect((await findOrder(order.id)).state).toBe('cancelled')
    expect(
      await t.db
        .select({ id: ledgerJournals.id })
        .from(ledgerJournals)
        .where(eq(ledgerJournals.reference, order.id))
    ).toEqual(journals)
    expect(await health(t.db)).toMatchObject({ ok: true })
    expect((await balancesOf(order.customerId)).USD.locked).toBe(0n)
    vi.restoreAllMocks()
  })

  it('needs a fresh code, spent by one write', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()

    const refused = await ask(admin, order)
    expect(refused.status).toBe(403)
    expect(await problemOf(refused)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:order:resolve',
    })

    // One for this order does nothing for the next
    const next = await stuckOrder()
    await verify(admin, order)
    expect((await problemOf(await ask(admin, next))).code).toBe(
      'STEP_UP_REQUIRED'
    )
    expect((await ask(admin, order)).status).toBe(200)
    expect((await problemOf(await ask(admin, next))).code).toBe(
      'STEP_UP_REQUIRED'
    )
    expect((await findOrder(next.id)).state).toBe('submitted')
    expect(cancels).toHaveLength(1)
  })

  it('refuses an old copy with STALE_RECORD, and asks the broker nothing', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    // A change made since the person loaded it
    await t.db
      .update(orders)
      .set({ attempt: order.attempt + 1 })
      .where(eq(orders.id, order.id))

    const response = await cancel(admin, order)

    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('STALE_RECORD')
    expect((await findOrder(order.id)).state).toBe('submitted')
    expect(cancels).toEqual([])
    expect(await opsRowsOf(order)).toEqual([])
  })

  it('refuses an order the sweeper still asks about, and says for how long', async () => {
    const admin = await person(['ops_admin'])
    const order = await placeTestOrder(t, { now: clock, stuck: false })
    await t.db
      .update(orders)
      .set({
        createdAt: new Date(
          clock.getTime() - ORDER_POLLING_MAX_AGE_MS + 3 * 60 * 60_000
        ),
      })
      .where(eq(orders.id, order.id))
    const fresh = await findOrder(order.id)

    const response = await cancel(admin, fresh)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'ORDER_STILL_POLLED',
      detail:
        'The broker is still asked about this order. That stops in 3 hours.',
    })
    expect(cancels).toEqual([])
    expect(await findOrder(order.id)).toMatchObject({
      state: 'submitted',
      version: fresh.version,
    })
    expect(await opsRowsOf(order)).toEqual([])
  })

  it('refuses an order that ended, and one the broker does not have', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    expect((await cancel(admin, order)).status).toBe(200)
    const ended = await findOrder(order.id)
    const again = await cancel(admin, ended)
    expect(again.status).toBe(409)
    expect(await problemOf(again)).toMatchObject({
      code: 'ORDER_NOT_OPEN',
      detail: 'This order was cancelled already.',
    })

    // Placed, and its first event never ran
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 1_000_00n)
    const created = await withTx(t.db, (tx) =>
      placeOrder(tx, {
        customerId: customer.id,
        symbol: 'ACME',
        side: 'buy',
        type: 'market',
        quantity: 1_000_000n,
        limitPrice: null,
        now: new Date(clock.getTime() - ORDER_POLLING_MAX_AGE_MS - 1),
        actor: { type: 'system' },
        trigger: 'manual',
      })
    )
    const notThere = await cancel(admin, created)
    expect(notThere.status).toBe(409)
    expect((await problemOf(notThere)).code).toBe('ORDER_NOT_AT_BROKER')
    expect((await findOrder(created.id)).state).toBe('created')
    expect(cancels).toEqual([`order-cancel:${order.id}`])
  })

  it('answers 404 to the customer the order belongs to, as for one that does not exist', async () => {
    const both = await person(['ops_admin', 'customer'])
    const customer = (await customerOfUser(t.db, both.id))!
    const order = await placeTestOrder(t, {
      now: clock,
      customerId: customer.id,
    })
    const missing = await problemOf(
      await call('getOpsOrder', {
        cookie: both.cookie,
        params: { orderId: crypto.randomUUID() },
      })
    )
    /** A problem without the id of its request, which differs every time. */
    const withoutId = (problem: Problem) =>
      Object.fromEntries(
        Object.entries(problem).filter(([key]) => key !== 'requestId')
      )

    // Not its state, a stale version or a note: nothing about it at all
    for (const response of [
      await call('getOpsOrder', {
        cookie: both.cookie,
        params: { orderId: order.id },
      }),
      await cancel(both, order),
      await cancel(both, { ...order, version: order.version + 7 }),
    ]) {
      expect(response.status).toBe(404)
      expect(withoutId(await problemOf(response))).toEqual(withoutId(missing))
    }
    expect(missing.code).toBe('NOT_FOUND')
    expect((await findOrder(order.id)).state).toBe('submitted')
    expect(cancels).toEqual([])
    for (const view of ['all', 'stuck']) {
      const list = (await (
        await call('listOpsOrders', {
          cookie: both.cookie,
          query: { view, customerId: customer.id },
        })
      ).json()) as { orders: OpsOrderSummary[] }
      expect(list.orders).toEqual([])
    }

    // Someone else sees it and can end it
    const other = await person(['ops_admin'])
    const listed = (await (
      await call('listOpsOrders', {
        cookie: other.cookie,
        query: { customerId: customer.id },
      })
    ).json()) as { orders: OpsOrderSummary[] }
    expect(listed.orders.map((row) => row.id)).toEqual([order.id])
    expect((await cancel(other, order)).status).toBe(200)
  })

  it('answers 503 when the broker does not answer, changes nothing, and works when sent again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    const down = mockBroker()
    brokerProvider.override({
      ...down,
      cancelOrder: async (input) => {
        cancels.push(input.key)
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.timeout,
          retryable: true,
          provider: 'broker',
        })
      },
    })
    const key = crypto.randomUUID()

    const failed = await cancel(admin, order, { key })

    expect(failed.status).toBe(503)
    expect((await problemOf(failed)).code).toBe('ORDER_BROKER_UNAVAILABLE')
    expect(await findOrder(order.id)).toMatchObject({
      state: 'submitted',
      version: order.version,
    })
    expect(await opsRowsOf(order)).toEqual([])

    // The grant is spent only with a write that went through
    brokerProvider.override(countingBroker())
    const sent = await ask(admin, order, { key })
    expect(sent.status).toBe(200)
    expect(cancels).toEqual([
      `order-cancel:${order.id}`,
      `order-cancel:${order.id}`,
    ])
    vi.restoreAllMocks()
  })

  it('answers 502 when the broker refuses the cancel for good', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    brokerProvider.override({
      ...mockBroker(),
      cancelOrder: async () => {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'broker',
        })
      },
    })

    const response = await cancel(admin, order)

    expect(response.status).toBe(502)
    expect((await problemOf(response)).code).toBe('ORDER_BROKER_REFUSED')
    expect((await findOrder(order.id)).state).toBe('submitted')
    vi.restoreAllMocks()
  })

  it.each([
    [
      true,
      503,
      'ORDER_BROKER_UNAVAILABLE',
      'The broker took the cancel, and reading the order back failed. Send it again: the same cancel goes under the same key, and its answer is read.',
    ],
    [
      false,
      502,
      'ORDER_BROKER_REFUSED',
      "The broker took the cancel, and refused to say where the order stands. Nothing changed here, and nothing reads the order again on its own: requeue its dead event if it has one, or ask an engineer. The log has the broker's answer.",
    ],
  ] as const)(
    'says the cancel was sent when only reading the order back fails (retryable: %s)',
    async (retryable, status, code, detail) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const admin = await person(['ops_admin'])
      const order = await stuckOrder()
      const broker = answeringBroker({ cancel: 'accepted', get: 'accepted' })
      brokerProvider.override({
        ...broker,
        getOrder: async () => {
          throw new ProviderError({
            code: retryable
              ? PROVIDER_ERROR_CODES.timeout
              : PROVIDER_ERROR_CODES.invalid_request,
            retryable,
            provider: 'broker',
          })
        },
      })

      const response = await cancel(admin, order)

      expect(response.status).toBe(status)
      const problem = await problemOf(response)
      expect(problem.code).toBe(code)
      expect(problem.detail).toBe(detail)
      expect(broker.asked.cancel).toBe(1)
      expect(await findOrder(order.id)).toMatchObject({
        state: 'submitted',
        version: order.version,
      })
      vi.restoreAllMocks()
    }
  )

  it('needs a note from the list', async () => {
    const admin = await person(['ops_admin'])
    const order = await stuckOrder()
    for (const body of [
      { expectedVersion: order.version },
      { expectedVersion: order.version, note: 'It looked old to me' },
      { expectedVersion: 0, note: 'CUSTOMER_ASKED_SUPPORT' },
    ]) {
      const response = await ask(admin, order, { body })
      expect(response.status).toBe(422)
    }
    expect(cancels).toEqual([])
  })
})

describe('GET /api/ops/v1/orders/{orderId}', () => {
  it('shows the order, its customer, moves, journals, trail, events and gate', async () => {
    const user = await createTestUser(testAuth, t)
    const customer = await createTestCustomer(t, { userId: user.id })
    const order = await placeTestOrder(t, {
      now: clock,
      customerId: customer.id,
    })
    const auditor = await person(['auditor'])

    const response = await call('getOpsOrder', {
      cookie: auditor.cookie,
      params: { orderId: order.id },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as OpsOrder
    expect(body).toMatchObject({
      id: order.id,
      customerId: customer.id,
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: '1.000000',
      state: 'submitted',
      stuck: 'polling_ended',
      pollingEndsAt: new Date(
        order.createdAt.getTime() + ORDER_POLLING_MAX_AGE_MS
      ).toISOString(),
      brokerReference: order.providerRef,
      version: order.version,
      customer: {
        id: customer.id,
        userId: user.id,
        name: user.name,
        status: 'active',
      },
      fills: [],
      actions: {
        cancelAtBroker: {
          allowed: false,
          reason: 'ORDER_RESOLVE_NOT_PERMITTED',
          message:
            'Your role can look at orders but cannot end them at the broker.',
        },
      },
    })
    expect(body.timeline.map((step) => [step.state, step.tone])).toEqual([
      ['created', 'done'],
      ['submitted', 'current'],
    ])
    expect((body.postings ?? []).map((posting) => posting.kind)).toEqual([
      'trade.buy.locked',
    ])
    expect(body.auditTrail?.entries.map((entry) => entry.action)).toEqual([
      'orders.order.placed',
      'orders.order.submitted',
    ])
    expect(body.events).toEqual([
      expect.objectContaining({ type: 'order.created', status: 'done' }),
    ])
    // Nothing a provider said beyond its reference, and no event payload
    expect(JSON.stringify(body.events)).not.toMatch(/payload|lastError/)
  })

  it('leaves the audit trail out for a role that does not read the audit log', async () => {
    const reviewer = await person(['ops_reviewer'])
    const order = await stuckOrder()
    const response = await call('getOpsOrder', {
      cookie: reviewer.cookie,
      params: { orderId: order.id },
    })
    const body = (await response.json()) as OpsOrder
    expect(body.auditTrail).toBeNull()
    expect(body.postings).not.toEqual([])
  })

  it('sends the journals and the events only to a role that reads the ledger and the outbox', async () => {
    const order = await stuckOrder()
    const view = (permissions: Permission[]) =>
      opsOrderView(t.db, {
        order,
        auth: testAuth.adapter,
        viewer: { id: 'user_reader', permissions },
        now: clock,
      })

    const orders = await view(['ops:orders:read'])
    expect(orders).toMatchObject({
      postings: null,
      events: null,
      auditTrail: null,
    })
    const all = await view([
      'ops:orders:read',
      'ops:ledger:read',
      'ops:outbox:read',
    ])
    expect(all.postings).toHaveLength(1)
    expect(all.events).toHaveLength(1)
  })

  it('opens the action to an admin on a stuck order of someone else', async () => {
    const admin = await person(['ops_admin', 'customer'])
    const order = await stuckOrder()
    const response = await call('getOpsOrder', {
      cookie: admin.cookie,
      params: { orderId: order.id },
    })
    expect(((await response.json()) as OpsOrder).actions).toEqual({
      cancelAtBroker: { allowed: true },
    })
  })

  it('answers 404 for an order that does not exist, and 422 for an id that is not one', async () => {
    const reviewer = await person(['ops_reviewer'])
    const missing = await call('getOpsOrder', {
      cookie: reviewer.cookie,
      params: { orderId: crypto.randomUUID() },
    })
    expect(missing.status).toBe(404)
    expect((await problemOf(missing)).code).toBe('NOT_FOUND')
    const malformed = await call('getOpsOrder', {
      cookie: reviewer.cookie,
      params: { orderId: 'not-an-id' },
    })
    expect(malformed.status).toBe(422)
  })
})

describe('GET /api/ops/v1/orders', () => {
  // A database of its own, so every order in it is known
  let own: TestDb
  let ownAuth: TestAuth
  let reviewer: Person
  const placed: Order[] = []

  beforeAll(async () => {
    own = await createTestDb({ poolMax: 10 })
    ownAuth = createTestAuth(own)
    useRuntime(own, ownAuth)
    reviewer = await person(['ops_reviewer'], ownAuth, own)
    // Three stuck and two that the sweeper still asks about, a minute
    // apart, oldest first
    for (const stuck of [true, false, true, false, true]) {
      clock = new Date(clock.getTime() + 60_000)
      placed.push(await placeTestOrder(own, { now: clock, stuck }))
    }
    // A sixth, a day and a half old and past its end, that a dead poll
    // holds back: stuck before its age
    clock = new Date(clock.getTime() + 60_000)
    const held = await placeTestOrder(own, { now: clock, stuck: false })
    await own.db
      .update(orders)
      .set({
        createdAt: new Date(clock.getTime() - 36 * 60 * 60_000),
        expiresAt: new Date(clock.getTime() - 60_000),
      })
      .where(eq(orders.id, held.id))
    const { eventId } = await append(own.db, {
      aggregateType: 'order',
      aggregateId: held.id,
      type: 'order.poll',
      key: 'attempt:1',
      payload: { orderId: held.id, attempt: 1 },
    })
    await own.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))
    placed.push(held)
  })

  afterAll(async () => {
    useRuntime(t, testAuth)
    await own.close()
  })

  const page = async (query: Record<string, string> = {}) => {
    const response = await call('listOpsOrders', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status).toBe(200)
    return (await response.json()) as {
      orders: OpsOrderSummary[]
      nextCursor: string | null
    }
  }

  const ids = (rows: { id: string }[]) => rows.map((row) => row.id)
  /** The stuck ones, oldest first: three past their age, then the held one. */
  const stuck = () => [placed[0], placed[2], placed[4], placed[5]]

  it('lists every order newest first, each with why it is stuck', async () => {
    const { orders: rows, nextCursor } = await page()
    // Moving created_at back makes the stuck ones the oldest
    expect(ids(rows)).toEqual(
      ids([placed[3], placed[1], placed[5], placed[4], placed[2], placed[0]])
    )
    expect(nextCursor).toBeNull()
    expect(rows.find((row) => row.id === placed[0].id)?.stuck).toBe(
      'polling_ended'
    )
    expect(rows.find((row) => row.id === placed[1].id)?.stuck).toBeNull()
    expect(rows.find((row) => row.id === placed[5].id)?.stuck).toBe('held_back')
  })

  it('lists the stuck orders oldest first, the same ones the sweeper counts', async () => {
    const { orders: rows } = await page({ view: 'stuck' })
    expect(ids(rows)).toEqual(ids(stuck()))
    const { stuck: counted } = await orderSweeper.run(own.db, {
      now: clock,
      budgetMs: 5_000,
    })
    expect(counted).toBe(rows.length)
  })

  it('walks a view a page at a time, each order once', async () => {
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const next: Awaited<ReturnType<typeof page>> = await page({
        view: 'stuck',
        limit: '2',
        ...(cursor ? { cursor } : {}),
      })
      seen.push(...ids(next.orders))
      cursor = next.nextCursor
    } while (cursor)
    expect(seen).toEqual(ids(stuck()))
  })

  it('narrows the list by state, side, symbol, customer and id', async () => {
    const target = placed[2]
    expect(ids((await page({ orderId: target.id })).orders)).toEqual([
      target.id,
    ])
    expect(ids((await page({ customerId: target.customerId })).orders)).toEqual(
      [target.id]
    )
    expect((await page({ state: 'filled' })).orders).toEqual([])
    expect((await page({ side: 'sell' })).orders).toEqual([])
    expect((await page({ symbol: 'ACME' })).orders).toEqual([])
    expect((await page({ symbol: 'NOVA', side: 'buy' })).orders).toHaveLength(6)
    expect(
      ids((await page({ view: 'stuck', orderId: placed[1].id })).orders)
    ).toEqual([])
  })

  it.each([
    ['text that is not a cursor', 'not-a-cursor'],
    [
      'a cursor of the other view',
      encodeOpsOrderCursor(
        { at: new Date(), id: crypto.randomUUID() },
        'stuck'
      ),
    ],
  ])('refuses %s', async (_, cursor) => {
    const response = await call('listOpsOrders', {
      cookie: reviewer.cookie,
      query: { cursor },
    })
    expect(response.status).toBe(422)
    expect((await problemOf(response)).errors?.[0].path).toBe('cursor')
  })

  it.each<Record<string, string>>([
    { view: 'old' },
    { state: 'open' },
    { customerId: 'someone' },
    { limit: '101' },
  ])('refuses %j', async (query) => {
    const response = await call('listOpsOrders', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status).toBe(422)
  })
})
