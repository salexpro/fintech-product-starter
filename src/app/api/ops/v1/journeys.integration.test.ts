import { and, eq } from 'drizzle-orm'
import { Client } from 'pg'
import { z } from 'zod'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { otherTourMessage, type DemoStaffName } from '~domain/demo/journeys'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { withTx } from '~server/db/client'
import { fileApproval } from '~server/approvals/store'
import {
  customers,
  demoJourneys,
  kycApplications,
  outboxEvents,
  type DemoJourneyRecord,
} from '~server/db/schema'
import {
  journeyCookieName,
  journeyCookieValue,
  journeyHash,
  recordJourney,
} from '~server/demo/journeys'
import type { RouteContract } from '~server/http/contract'
import { defineContract, problemsOf } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import { defineRoute, type RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { outboxHandlers } from '~server/outbox/handlers'
import { outboxEventVersion } from '~server/outbox/ops-events'
import { openTestBreak } from '~test/setup/test-break'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { parkedTestDeposit, reviewedTestSend } from '~test/setup/test-transfer'
import { businessSteps } from '~test/support/business'
import {
  onboardingHarness,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { POST as approveApproval } from './approvals/[approvalId]/approve/route'
import { GET as getApproval } from './approvals/[approvalId]/route'
import { GET as getOpsConversion } from './conversions/[conversionId]/route'
import { POST as pollConversionAgain } from './conversions/[conversionId]/poll-again/route'
import { POST as releaseHold } from './holds/[holdId]/release/route'
import { GET as getHold } from './holds/[holdId]/route'
import { POST as decideKybApplication } from './kyb/applications/[applicationId]/decision/route'
import { GET as getKybApplication } from './kyb/applications/[applicationId]/route'
import { POST as decideKycApplication } from './kyc/applications/[applicationId]/decision/route'
import { GET as getKycApplication } from './kyc/applications/[applicationId]/route'
import { POST as cancelOrderAtBroker } from './orders/[orderId]/cancel-at-broker/route'
import { GET as getOpsOrder } from './orders/[orderId]/route'
import { POST as requeueOutboxEvent } from './outbox/events/[eventId]/requeue/route'
import { GET as getOutboxEvent } from './outbox/events/[eventId]/route'
import { POST as approveTravelRule } from './travel-rule/[transferId]/approve/route'
import { GET as getTravelRule } from './travel-rule/[transferId]/route'
import { POST as resolveTransfer } from './transfers/[transferId]/resolve/route'
import { POST as resolveReconBreak } from './reconciliation/breaks/[breakId]/resolve/route'
import { GET as getReconBreak } from './reconciliation/breaks/[breakId]/route'
import { GET as getOpsTransfer } from './transfers/[transferId]/route'

// In demo mode one visitor as Riley or Morgan must not spoil another
// visitor's tour. Each browser holds a journey, each record a customer
// makes keeps the journey of the browser that made it, and an ops
// action on such a record is open only from that browser. The routes
// are called the way Next.js calls them, on a real database, by one
// member of staff from two browsers, as two visitors who both picked
// the same persona would be.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const ORIGIN = 'http://localhost:3000'

/** A browser, by the journey id the server gave it. Plainly fake values. */
interface Browser {
  id: string
}
const A: Browser = { id: 'a'.repeat(43) }
const B: Browser = { id: 'b'.repeat(43) }

/** The journey cookie the server gave this browser. */
const cookieOf = (browser: Browser) =>
  `${journeyCookieName()}=${journeyCookieValue(browser.id)}`

/** A write route that makes an order, as a customer write would. */
const testOrderContract = defineContract({
  operationId: 'testMakeJourneyOrder',
  method: 'POST',
  path: '/api/test/journey-orders',
  summary: 'A customer write that makes an order',
  tag: 'Test',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'order',
  rateLimit: null,
  request: { body: z.object({}) },
  responses: {
    201: { description: 'Made.', body: z.object({ id: z.string() }) },
  },
})
const testMakeJourneyOrder = defineRoute(testOrderContract, {
  isResourceClosed: async () => false,
})(async () => {
  const id = crypto.randomUUID()
  return { status: 201, body: { id }, resource: { type: 'order', id } }
})

const handlers: Record<string, Handler> = {
  getHold,
  releaseHold,
  getTravelRule,
  approveTravelRule,
  getApproval,
  approveApproval,
  getOpsTransfer,
  resolveTransfer,
  getOpsOrder,
  cancelOrderAtBroker,
  getOpsConversion,
  pollConversionAgain,
  getKybApplication,
  decideKybApplication,
  getReconBreak,
  resolveReconBreak,
  getKycApplication,
  decideKycApplication,
  getOutboxEvent,
  requeueOutboxEvent,
  testMakeJourneyOrder,
}

let t: TestDb
let h: OnboardingHarness
let staff: Caller

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  h = onboardingHarness(t)
  // The same routes with step-up off: what is under test is the gate,
  // and a step-up a visitor passes says nothing about their journey
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: h.memory.adapter,
    stepUpEnforcement: 'off',
    // One person acts here. The request below is filed by hand
    secondApprovalFrom: null,
    now: () => h.now(),
  })
  staff = await h.person(['ops_admin'])
}, 120_000)

afterAll(async () => {
  h.close()
  await t.close()
})

beforeEach(() => {
  demo.on = true
  // Each test has a write budget of its own (DEMO_WRITE_BUDGET)
  h.advance(601)
})

interface CallOptions {
  params?: Record<string, string>
  body?: unknown
}

/** Calls a route as this person, from this browser, or from none. */
function call(
  operationId: string,
  caller: Caller,
  browser: Browser | null,
  options: CallOptions = {}
) {
  const contract = [...contracts, testOrderContract].find(
    (c: RouteContract) => c.operationId === operationId
  )!
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const headers = new Headers(caller.headers)
  headers.set('origin', ORIGIN)
  if (browser) headers.set('cookie', cookieOf(browser))
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${ORIGIN}${path}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

/** Records that this browser made the record, as a customer write does. */
async function madeBy(
  browser: Browser | null,
  type: DemoJourneyRecord,
  id: string
) {
  if (!browser) return
  await withTx(t.db, (tx) =>
    recordJourney(
      tx,
      new Request(`${ORIGIN}/api/v1/test`, {
        headers: { cookie: cookieOf(browser) },
      }),
      { type, id }
    )
  )
}

/**
 * The text of every statement sent to the database while `work` runs,
 * by any connection of this file's pool.
 */
async function statementsOf(work: () => Promise<void>): Promise<string[]> {
  const sent: string[] = []
  const query = Client.prototype.query
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const [first] = args
    sent.push(
      typeof first === 'string'
        ? first
        : String((first as { text?: unknown } | undefined)?.text ?? '')
    )
    return (query as (...rest: unknown[]) => unknown).apply(this, args)
  } as typeof query)
  try {
    await work()
    return sent
  } finally {
    spy.mockRestore()
  }
}

/** The statements that read or write the journeys table. */
const aboutJourneys = (sent: string[]) =>
  sent.filter((text) => text.includes('demo_journeys'))

const journeysOf = (type: DemoJourneyRecord, id: string) =>
  t.db
    .select({ journey: demoJourneys.journey })
    .from(demoJourneys)
    .where(
      and(eq(demoJourneys.recordType, type), eq(demoJourneys.recordId, id))
    )

/** An identity application in review, submitted from this browser. */
async function applicationInReview(browser: Browser | null) {
  const customer = await h.customer()
  if (browser) customer.headers.set('cookie', cookieOf(browser))
  await h.submit(customer)
  expect((await h.pick(customer, 'refer')).status).toBe(200)
  const view = await h.until(customer, 'with_reviewer')
  return view.application!
}

/**
 * A dead event on a transfer, of a type the app handles and that does
 * nothing, as the drain leaves an event that used every attempt.
 */
async function deadTransferEvent(transferId: string) {
  const type = 'example.noop'
  const { eventId } = await append(t.db, {
    aggregateType: 'transfer',
    aggregateId: transferId,
    type,
    key: 'journey',
    payload: { transferId },
  })
  const maxAttempts =
    outboxHandlers.optionsOf(type).maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const [dead] = await t.db
    .update(outboxEvents)
    .set({ status: 'dead', attempts: maxAttempts })
    .where(eq(outboxEvents.eventId, eventId))
    .returning()
  return { event: dead, version: outboxEventVersion(dead, maxAttempts) }
}

/** One kind of record, the ops action on it, and the read that gates it. */
interface Kind {
  name: string
  staff: DemoStaffName
  read: string
  act: string
  /** The action's key in the read's `actions`. */
  action: string
  /** A record in a state the action accepts, made from this browser. */
  make: (browser: Browser | null) => Promise<{
    params: Record<string, string>
    body: unknown
  }>
}

const KINDS: Kind[] = [
  {
    name: 'a hold, through its transfer',
    staff: 'Riley',
    read: 'getHold',
    act: 'releaseHold',
    action: 'release',
    make: async (browser) => {
      const hold = await openTestHold(t)
      await madeBy(browser, 'transfer', hold.subjectId)
      return {
        params: { holdId: hold.id },
        body: { expectedVersion: hold.version, note: 'KNOWN_COUNTERPARTY' },
      }
    },
  },
  {
    name: 'a transfer',
    staff: 'Morgan',
    read: 'getOpsTransfer',
    act: 'resolveTransfer',
    action: 'failed',
    make: async (browser) => {
      const transfer = await parkedTestDeposit(t, { now: h.now() })
      await madeBy(browser, 'transfer', transfer.id)
      return {
        params: { transferId: transfer.id },
        body: {
          to: 'failed',
          note: 'DUPLICATE',
          expectedVersion: transfer.version,
        },
      }
    },
  },
  {
    name: 'a Travel Rule record, through its transfer',
    staff: 'Riley',
    read: 'getTravelRule',
    act: 'approveTravelRule',
    action: 'approve',
    make: async (browser) => {
      const transfer = await reviewedTestSend(t, { now: h.now() })
      await madeBy(browser, 'transfer', transfer.id)
      return {
        params: { transferId: transfer.id },
        body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 2 },
      }
    },
  },
  {
    name: 'a request for a second person, through its hold',
    staff: 'Riley',
    read: 'getApproval',
    act: 'approveApproval',
    action: 'approve',
    make: async (browser) => {
      const hold = await openTestHold(t)
      await madeBy(browser, 'transfer', hold.subjectId)
      const customer = await t.db.query.customers.findFirst({
        where: eq(customers.id, hold.customerId),
      })
      const asker = await h.person(['ops_reviewer'])
      const request = await withTx(t.db, (tx) =>
        fileApproval(tx, {
          ask: { action: 'hold.release', payload: { direction: 'out' } },
          subject: {
            id: hold.id,
            version: hold.version,
            aboutUserId: customer!.userId,
            money: hold,
          },
          requestedBy: asker.userId,
          now: h.now(),
        })
      )
      return {
        params: { approvalId: request.id },
        body: { expectedVersion: request.version },
      }
    },
  },
  {
    name: 'an order',
    staff: 'Morgan',
    read: 'getOpsOrder',
    act: 'cancelOrderAtBroker',
    action: 'cancelAtBroker',
    make: async (browser) => {
      const order = await placeTestOrder(t, { now: h.now() })
      await madeBy(browser, 'order', order.id)
      return {
        params: { orderId: order.id },
        body: {
          expectedVersion: order.version,
          note: 'BROKER_NO_FINAL_ANSWER',
        },
      }
    },
  },
  {
    name: 'a conversion',
    staff: 'Morgan',
    read: 'getOpsConversion',
    act: 'pollConversionAgain',
    action: 'pollAgain',
    make: async (browser) => {
      const conversion = await submitTestConversion(t, { now: h.now() })
      await madeBy(browser, 'conversion', conversion.id)
      return {
        params: { conversionId: conversion.id },
        body: {
          expectedVersion: conversion.version,
          note: 'ISSUER_STILL_WORKING',
        },
      }
    },
  },
  {
    name: 'a reconciliation break, through its transfer',
    staff: 'Morgan',
    read: 'getReconBreak',
    act: 'resolveReconBreak',
    action: 'EXPLAINED_OUTSIDE',
    make: async (browser) => {
      const transfer = await parkedTestDeposit(t, { now: h.now() })
      await madeBy(browser, 'transfer', transfer.id)
      const row = await openTestBreak(t, {
        type: 'duplicate_at_bank',
        transferId: transfer.id,
      })
      return {
        params: { breakId: row.id },
        body: { reason: 'EXPLAINED_OUTSIDE', expectedVersion: row.version },
      }
    },
  },
  {
    name: 'a dead event of a transfer',
    staff: 'Morgan',
    read: 'getOutboxEvent',
    act: 'requeueOutboxEvent',
    action: 'requeue',
    make: async (browser) => {
      const transferId = crypto.randomUUID()
      await madeBy(browser, 'transfer', transferId)
      const { event, version } = await deadTransferEvent(transferId)
      return {
        params: { eventId: event.eventId },
        body: { note: 'FIX_RELEASED', expectedVersion: version },
      }
    },
  },
  {
    name: 'a business application, submitted through its route',
    staff: 'Riley',
    read: 'getKybApplication',
    act: 'decideKybApplication',
    action: 'approve',
    make: async (browser) => {
      const customer = await h.customer()
      if (browser) customer.headers.set('cookie', cookieOf(browser))
      const { id, version } = await businessSteps(t, h).toReview(customer)
      return {
        params: { applicationId: id },
        body: { decision: 'approve', expectedVersion: version },
      }
    },
  },
  {
    name: 'an identity application, submitted through its route',
    staff: 'Riley',
    read: 'getKycApplication',
    act: 'decideKycApplication',
    action: 'approve',
    make: async (browser) => {
      const application = await applicationInReview(browser)
      const [row] = await t.db
        .select({ version: kycApplications.version })
        .from(kycApplications)
        .where(eq(kycApplications.id, application.id))
      return {
        params: { applicationId: application.id },
        body: { decision: 'approve', expectedVersion: row.version },
      }
    },
  },
]

/** The answer the read gives for the action, from this browser. */
async function answerFor(
  kind: Kind,
  params: Record<string, string>,
  browser: Browser | null
) {
  const response = await call(kind.read, staff, browser, { params })
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    actions: Record<string, unknown>
  }
  return body.actions[kind.action]
}

describe.each(KINDS)('in demo mode, $name', (kind) => {
  it('is worked only from the browser that made it, and the other sees why', async () => {
    const { params, body } = await kind.make(A)
    const refusal = {
      allowed: false,
      reason: 'DEMO_OTHER_TOUR',
      message: otherTourMessage(kind.staff),
    }

    // The screen and the server agree, from another browser and from
    // one that holds no journey
    for (const browser of [B, null]) {
      expect(await answerFor(kind, params, browser)).toEqual(refusal)
      const refused = await call(kind.act, staff, browser, { params, body })
      expect(refused.status).toBe(403)
      expect((await refused.json()) as Problem).toMatchObject({
        code: 'DEMO_OTHER_TOUR',
        detail: otherTourMessage(kind.staff),
      })
    }

    // And the API reference lists the refusal for the action
    const contract = contracts.find((c) => c.operationId === kind.act)!
    expect(problemsOf(contract)).toContainEqual(
      expect.objectContaining({ status: 403, code: 'DEMO_OTHER_TOUR' })
    )

    expect(await answerFor(kind, params, A)).toEqual({ allowed: true })
    const done = await call(kind.act, staff, A, { params, body })
    expect(done.status).toBe(200)
  }, 120_000)

  it('is open to every browser when the demo world made it', async () => {
    const { params, body } = await kind.make(null)
    expect(await answerFor(kind, params, A)).toEqual({ allowed: true })
    expect(await answerFor(kind, params, B)).toEqual({ allowed: true })
    const done = await call(kind.act, staff, B, { params, body })
    expect(done.status).toBe(200)
  }, 120_000)
})

describe.each(KINDS)('with demo mode off, $name', (kind) => {
  it('is worked as before, whatever a browser sends and the table holds', async () => {
    const { params, body } = await kind.make(A)
    demo.on = false
    const sent = await statementsOf(async () => {
      expect(await answerFor(kind, params, B)).toEqual({ allowed: true })
      const done = await call(kind.act, staff, B, { params, body })
      expect(done.status).toBe(200)
    })
    // The screen and the action asked the database, and never the
    // journeys table, though it holds the record's journey
    expect(sent.length).toBeGreaterThan(0)
    expect(aboutJourneys(sent)).toEqual([])
  }, 120_000)
})

describe('two browsers, each with a hold of its own', () => {
  it('each releases its own hold only, and is told why not the other', async () => {
    const holds = KINDS[0]
    const ofA = await holds.make(A)
    const ofB = await holds.make(B)

    const crossed = await call('releaseHold', staff, A, ofB)
    expect(crossed.status).toBe(403)
    expect(((await crossed.json()) as Problem).detail).toBe(
      "This belongs to another visitor's tour; continue as Riley from the same browser that made it."
    )

    expect((await call('releaseHold', staff, A, ofA)).status).toBe(200)
    expect((await call('releaseHold', staff, B, ofB)).status).toBe(200)
  }, 120_000)
})

describe('the journey of what a customer write makes', () => {
  it('is kept, hashed, for an identity application, in demo mode', async () => {
    const application = await applicationInReview(A)
    expect(await journeysOf('kyc_application', application.id)).toEqual([
      { journey: journeyHash(A.id) },
    ])
    expect(journeyHash(A.id)).not.toBe(A.id)
  }, 120_000)

  it('is kept for any kind a customer write makes, through defineRoute', async () => {
    const response = await call('testMakeJourneyOrder', staff, B, { body: {} })
    expect(response.status).toBe(201)
    const { id } = (await response.json()) as { id: string }
    expect(await journeysOf('order', id)).toEqual([
      { journey: journeyHash(B.id) },
    ])
  })

  it('is not kept for a browser that holds none', async () => {
    const response = await call('testMakeJourneyOrder', staff, null, {
      body: {},
    })
    const { id } = (await response.json()) as { id: string }
    expect(await journeysOf('order', id)).toEqual([])
  })

  it('is not kept, and the table not touched, with demo mode off', async () => {
    demo.on = false
    let order = ''
    let application = ''
    const sent = await statementsOf(async () => {
      const response = await call('testMakeJourneyOrder', staff, A, {
        body: {},
      })
      expect(response.status).toBe(201)
      order = ((await response.json()) as { id: string }).id
      application = (await applicationInReview(A)).id
    })
    // Neither written nor read while the writes ran
    expect(sent.length).toBeGreaterThan(0)
    expect(aboutJourneys(sent)).toEqual([])
    expect(await journeysOf('order', order)).toEqual([])
    expect(await journeysOf('kyc_application', application)).toEqual([])
  }, 120_000)
})
