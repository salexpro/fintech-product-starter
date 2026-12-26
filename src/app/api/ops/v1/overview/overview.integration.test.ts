import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Permission } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import {
  conversionSweeper,
  countStuckConversions,
} from '~server/conversions/sweeper'
import { customerOfUser } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import {
  alerts,
  approvalRequests,
  conversions,
  customers,
  kybApplications,
  kycApplications,
  orders,
  outboxEvents,
  screeningHolds,
  transfers,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { opsOverview, type OpsOverview } from '~server/ops/overview'
import { append } from '~server/outbox/append'
import { countStuckOrders, orderSweeper } from '~server/orders/sweeper'
import { setSwitch } from '~server/system/switches'
import {
  stuckTransfers,
  transferStatusSweeper,
} from '~server/transfers/sweepers'
import { openTestBreak } from '~test/setup/test-break'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'
import { onPostgres } from '~test/setup/test-ledger'
import { reviewedTestSend } from '~test/setup/test-transfer'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { GET as getOpsOverview } from './route'

// The home of the ops console: for each caller, the counts their roles
// read, each counted the way its own list or sweeper counts it. One
// database of its own, so every count is known.

const ORIGIN = 'http://localhost:3000'

let t: TestDb
let memory: MemoryAuth
const clock = new Date('2026-03-02T09:00:00.000Z')

interface Caller {
  userId: string
  headers: Headers
}

async function person(roles: Role[] = []): Promise<Caller> {
  const user = memory.addUser()
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return { userId: user.id, headers: memory.signIn(user.id).headers }
}

function call(caller: Caller) {
  const headers = new Headers(caller.headers)
  headers.set('origin', ORIGIN)
  return getOpsOverview(
    new Request(`${ORIGIN}/api/ops/v1/overview`, { method: 'GET', headers }),
    { params: Promise.resolve({}) } satisfies RouteContext
  )
}

async function overviewOf(caller: Caller): Promise<OpsOverview> {
  const response = await call(caller)
  expect(response.status).toBe(200)
  return (await response.json()) as OpsOverview
}

const hoursAgo = (hours: number) =>
  new Date(clock.getTime() - hours * 60 * 60 * 1000)

const oldestTravelRule = hoursAgo(8)
const ownRequest = hoursAgo(7)
const oldestRequest = hoursAgo(6)

/** An application in review, written straight to the table. */
async function inReview(customerId: string, updatedAt: Date) {
  const [row] = await t.db
    .insert(kycApplications)
    .values({
      customerId,
      state: 'in_review',
      residenceCountry: 'PT',
      employmentStatus: 'employed',
      sourceOfFunds: 'salary',
      politicallyExposed: false,
      submissions: 1,
      submittedAt: updatedAt,
      updatedAt,
    })
    .returning()
  return row
}

/** A request to release a hold of this customer, still waiting. */
async function askedToRelease(
  customer: { id: string; userId: string },
  requestedAt: Date
) {
  await t.db.insert(approvalRequests).values({
    action: 'hold.release',
    subjectType: 'screening_hold',
    subjectId: crypto.randomUUID(),
    subjectVersion: 1,
    payload: {},
    aboutUserId: customer.userId,
    customerId: customer.id,
    asset: 'USD',
    amount: 500_00n,
    requestedBy: 'user_riley',
    requestedAt,
    expiresAt: new Date(+clock + 60 * 60 * 1000),
  })
}

/**
 * A bank deposit in the given state, written straight to the table. A
 * parked one was parked at `at`, its last change.
 */
async function deposit(
  customerId: string,
  state: 'parked' | 'pending',
  at: Date
) {
  const [row] = await t.db
    .insert(transfers)
    .values({
      customerId,
      kind: 'deposit',
      rail: 'bank',
      asset: 'USD',
      amount: 125_00n,
      state,
      parkedFrom: state === 'parked' ? 'pending' : null,
      failureReason: state === 'parked' ? 'STATUS_UNKNOWN' : null,
      fundingSourceId: 'fs_overview_test',
      parkedAt: state === 'parked' ? at : null,
      updatedAt: at,
    })
    .returning()
  return row
}

/** An outbox event of a record that used its last attempt. */
async function deadEvent(
  aggregateType: string,
  aggregateId: string,
  createdAt: Date
) {
  await withTx(t.db, (tx) =>
    append(tx, {
      aggregateType,
      aggregateId,
      type: `${aggregateType}.test_event`,
      key: crypto.randomUUID(),
      payload: {},
    })
  )
  await t.db
    .update(outboxEvents)
    .set({ status: 'dead', attempts: 3, lastError: 'Test', createdAt })
    .where(eq(outboxEvents.aggregateId, aggregateId))
}

let staffCustomer: Caller
let staffBusiness: Caller
// The member of staff's own records are the oldest of each queue, so
// leaving them out shows in the oldest age as well as in the count
const ownReview = hoursAgo(40)
const ownBusiness = hoursAgo(45)
const oldestBusiness = hoursAgo(30)
const oldestReview = hoursAgo(30)
const ownParked = hoursAgo(60)
const oldestParked = hoursAgo(50)
const ownDead = hoursAgo(5)
const oldestDead = hoursAgo(4)
const orderTooOld = new Date(+clock - ORDER_POLLING_MAX_AGE_MS - 60_000)
const ownOrder = new Date(+orderTooOld - 60_000)
const conversionTooOld = new Date(
  +clock - CONVERSION_POLLING_MAX_AGE_MS - 60_000
)
const ownConversion = new Date(+conversionTooOld - 60_000)
const ownBreakAt = hoursAgo(20)
const oldestBreakAt = hoursAgo(10)
let ownHoldAt: string
let oldestHoldAt: string

beforeAll(async () => {
  t = await createTestDb({ poolMax: 10 })
  memory = createMemoryAuth()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })

  // Identity reviews: two in review, one decided, and one about a
  // member of staff who is also a customer
  const applicants = await Promise.all(
    [0, 1, 2].map(() => createTestCustomer(t, { verified: false }))
  )
  await inReview(applicants[0].id, oldestReview)
  await inReview(applicants[1].id, hoursAgo(2))
  await t.db.insert(kycApplications).values({
    customerId: applicants[2].id,
    state: 'approved',
    residenceCountry: 'PT',
    employmentStatus: 'employed',
    sourceOfFunds: 'salary',
    politicallyExposed: false,
    submissions: 1,
    decidedAt: hoursAgo(1),
  })
  // Business applications: one in review, one that has been decided,
  for (const [state, updatedAt] of [
    ['in_review', oldestBusiness],
    ['rejected', hoursAgo(20)],
  ] as const) {
    const business = await createTestCustomer(t)
    await t.db
      .update(customers)
      .set({ kind: 'business', verifiedAt: null })
      .where(eq(customers.id, business.id))
    await t.db.insert(kybApplications).values({
      customerId: business.id,
      state,
      submissions: 1,
      updatedAt,
    })
  }
  // and one of another member of staff, who has a business
  staffBusiness = await person(['customer', 'ops_admin'])
  const theirs = await customerOfUser(t.db, staffBusiness.userId)
  if (!theirs) throw new Error('The customer role opens a customer')
  await t.db
    .update(customers)
    .set({ kind: 'business', verifiedAt: null })
    .where(eq(customers.id, theirs.id))
  await t.db.insert(kybApplications).values({
    customerId: theirs.id,
    state: 'in_review',
    submissions: 1,
    updatedAt: ownBusiness,
  })
  staffCustomer = await person(['customer', 'ops_admin'])
  // The customer role opens a customer record
  const ownCustomer = await customerOfUser(t.db, staffCustomer.userId)
  if (!ownCustomer) throw new Error('The customer role opens a customer')
  await inReview(ownCustomer.id, ownReview)

  // Holds: one about the same member of staff, opened first, then two
  // open and one decided
  ownHoldAt = (
    await openTestHold(t, { customerId: ownCustomer.id })
  ).createdAt.toISOString()
  const holds = [await openTestHold(t), await openTestHold(t)]
  oldestHoldAt = holds[0].createdAt.toISOString()
  const decided = await openTestHold(t)
  await t.db
    .update(screeningHolds)
    .set({
      state: 'rejected',
      decidedBy: 'someone',
      decidedAt: new Date(),
      note: 'OUTSIDE_POLICY',
    })
    .where(eq(screeningHolds.id, decided.id))

  // Travel Rule records in review: one about the member of staff, made
  // first, and one about someone else
  await reviewedTestSend(t, { customerId: ownCustomer.id, now: hoursAgo(9) })
  await reviewedTestSend(t, { now: oldestTravelRule })

  // Requests for a second person: one about the money of the member of
  // staff, made first, and one about someone else's
  await askedToRelease(ownCustomer, ownRequest)
  await askedToRelease(applicants[2], oldestRequest)

  // Transfers: one parked deposit of the member of staff, two of
  // someone else, and one of each under way behind a dead event
  await deposit(ownCustomer.id, 'parked', ownParked)
  const payer = await createTestCustomer(t)
  await deposit(payer.id, 'parked', oldestParked)
  await deposit(payer.id, 'parked', hoursAgo(3))
  const behind = await deposit(payer.id, 'pending', hoursAgo(4))
  await deadEvent(TRANSFER_AGGREGATE, behind.id, oldestDead)
  const ownBehind = await deposit(ownCustomer.id, 'pending', hoursAgo(5))
  await deadEvent(TRANSFER_AGGREGATE, ownBehind.id, ownDead)

  // Breaks: one of the member of staff, opened first, and two others
  const ownTransfer = await deposit(ownCustomer.id, 'pending', hoursAgo(6))
  await openTestBreak(t, { transferId: ownTransfer.id, openedAt: ownBreakAt })
  await openTestBreak(t, { openedAt: oldestBreakAt })
  await openTestBreak(t, { openedAt: hoursAgo(1) })

  // One more dead event, of a record no sweeper counts
  await deadEvent('test_record', crypto.randomUUID(), hoursAgo(1))

  // An order placed too long ago to be polled, one that is fine, and
  // one of the member of staff placed too long ago
  const symbol = Object.keys(INSTRUMENTS)[0] as InstrumentSymbol
  for (const [customerId, createdAt] of [
    [payer.id, orderTooOld],
    [payer.id, hoursAgo(0.01)],
    [ownCustomer.id, ownOrder],
  ] as const) {
    await t.db.insert(orders).values({
      customerId,
      symbol,
      side: 'sell',
      type: 'market',
      quantity: 1n,
      quotePrice: 100n,
      worstPrice: 95n,
      state: 'submitted',
      providerRef: `broker_${crypto.randomUUID()}`,
      createdAt,
      nextAttemptAt: new Date(clock.getTime() + 60 * 60 * 1000),
    })
  }

  // A conversion polled for too long, one that is fine, and one of the
  // member of staff polled for too long
  for (const [customerId, pollingSince] of [
    [payer.id, conversionTooOld],
    [payer.id, hoursAgo(0.01)],
    [ownCustomer.id, ownConversion],
  ] as const) {
    await t.db.insert(conversions).values({
      customerId,
      direction: 'mint',
      usdAmount: 50_00n,
      state: 'submitted',
      providerRef: `issuer_${crypto.randomUUID()}`,
      createdAt: pollingSince,
      pollingSince,
      nextAttemptAt: new Date(clock.getTime() + 60 * 60 * 1000),
    })
  }
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

describe('GET /api/ops/v1/overview: what each count says', () => {
  it('counts the queues as they list them, leaving out what is about the caller', async () => {
    const riley = await overviewOf(await person(['ops_reviewer']))
    expect(riley.identityReviews).toEqual({
      waiting: 3,
      oldestAt: ownReview.toISOString(),
    })
    expect(riley.businessReviews).toEqual({
      waiting: 2,
      oldestAt: ownBusiness.toISOString(),
    })
    expect(riley.holds).toEqual({ open: 3, oldestAt: ownHoldAt })
    expect(riley.approvals).toEqual({
      waiting: 2,
      oldestAt: ownRequest.toISOString(),
    })
    expect(riley.travelRuleReviews).toEqual({
      waiting: 2,
      oldestAt: hoursAgo(9).toISOString(),
    })
    expect(riley.transfers).toEqual({
      parked: 3,
      oldestParkedAt: ownParked.toISOString(),
      otherStuck: 2,
    })
    expect(riley.outbox).toEqual({ dead: 3, oldestAt: ownDead.toISOString() })
    expect(riley.orders).toEqual({
      stuck: 2,
      oldestAt: ownOrder.toISOString(),
    })
    expect(riley.conversions).toEqual({
      stuck: 2,
      oldestAt: ownConversion.toISOString(),
    })
    expect(riley.reconciliation).toEqual({
      openBreaks: 3,
      oldestAt: ownBreakAt.toISOString(),
      importProblem: null,
    })

    // The member of staff who applied, whose money is held, whose
    // deposit is parked, and whose order and conversion are stuck: none
    // of their own is in the counts or the ages
    const own = await overviewOf(staffCustomer)
    expect(own.identityReviews).toEqual({
      waiting: 2,
      oldestAt: oldestReview.toISOString(),
    })
    expect(own.holds).toEqual({ open: 2, oldestAt: oldestHoldAt })
    expect(own.approvals).toEqual({
      waiting: 1,
      oldestAt: oldestRequest.toISOString(),
    })
    expect(own.travelRuleReviews).toEqual({
      waiting: 1,
      oldestAt: oldestTravelRule.toISOString(),
    })
    // Neither their parked deposit nor the one behind a dead event, and
    // no number from which their own could be worked out
    expect(own.transfers).toEqual({
      parked: 2,
      oldestParkedAt: oldestParked.toISOString(),
      otherStuck: 1,
    })
    // Nor the dead event of their own deposit
    expect(own.outbox).toEqual({
      dead: 2,
      oldestAt: oldestDead.toISOString(),
    })
    expect(own.reconciliation).toEqual({
      openBreaks: 2,
      oldestAt: oldestBreakAt.toISOString(),
      importProblem: null,
    })
    // As the lists of stuck orders and conversions show them to them
    expect(own.orders).toEqual({
      stuck: 1,
      oldestAt: orderTooOld.toISOString(),
    })
    expect(own.orders?.stuck).toBe(
      await countStuckOrders(t.db, clock, staffCustomer.userId)
    )
    expect(own.conversions).toEqual({
      stuck: 1,
      oldestAt: conversionTooOld.toISOString(),
    })
    expect(own.conversions?.stuck).toBe(
      await countStuckConversions(t.db, clock, staffCustomer.userId)
    )
    // Nor their business, for the one who has one
    expect((await overviewOf(staffBusiness)).businessReviews).toEqual({
      waiting: 1,
      oldestAt: oldestBusiness.toISOString(),
    })
  })

  it('counts what is stuck exactly as each sweeper counts it', async () => {
    const overview = await overviewOf(await person(['auditor']))
    const run = (sweeper: typeof orderSweeper) =>
      sweeper.run(t.db, { now: clock, budgetMs: 5_000 })

    // Parked, and the other transfers the status sweeper calls stuck:
    // together, every one it counts
    expect(overview.transfers).toEqual({
      parked: 3,
      oldestParkedAt: ownParked.toISOString(),
      otherStuck: 2,
    })
    const transfersStuck =
      overview.transfers!.parked + overview.transfers!.otherStuck
    expect(transfersStuck).toBe(await stuckTransfers(t.db))
    expect(transfersStuck).toBe((await run(transferStatusSweeper)).stuck)

    expect(overview.orders?.stuck).toBe(2)
    expect(overview.orders?.stuck).toBe(await countStuckOrders(t.db, clock))
    expect(overview.orders?.stuck).toBe((await run(orderSweeper)).stuck)

    expect(overview.conversions?.stuck).toBe(2)
    expect(overview.conversions?.stuck).toBe(
      await countStuckConversions(t.db, clock)
    )
    expect(overview.conversions?.stuck).toBe(
      (await run(conversionSweeper)).stuck
    )

    expect(overview.outbox?.dead).toBe(3)
  })

  it('names the alerts of the platform, and leaves one about a queue to its count', async () => {
    const open = { facts: {}, remindAt: clock }
    await t.db.insert(alerts).values([
      {
        ...open,
        check: 'ledger_off',
        subject: 'does_not_add_up',
        openedAt: hoursAgo(1),
      },
      {
        ...open,
        check: 'schedule_late',
        subject: 'schedule',
        facts: { neverRan: false },
        openedAt: hoursAgo(3),
      },
      // About a queue. Its one record could be the reader's own
      {
        ...open,
        check: 'work_failed',
        subject: 'events',
        openedAt: hoursAgo(9),
      },
      {
        ...open,
        check: 'money_waiting',
        subject: 'holds',
        facts: { limitMs: 1 },
        openedAt: hoursAgo(8),
      },
      // Over
      {
        ...open,
        check: 'ledger_off',
        subject: 'unreachable',
        openedAt: hoursAgo(7),
        closedAt: hoursAgo(6),
      },
    ])
    try {
      const { alerts: said } = await overviewOf(await person(['auditor']))
      // Nor does a number have the other two in it, which would tell
      // somebody whose own list is empty that something of theirs waits
      expect(Object.keys(said!)).toEqual(['platform'])
      expect(
        said?.platform.map(({ check, severity, title, openedAt }) => [
          check,
          severity,
          title,
          openedAt,
        ])
      ).toEqual([
        [
          'schedule_late',
          'now',
          'The scheduled job does not run',
          hoursAgo(3).toISOString(),
        ],
        [
          'ledger_off',
          'now',
          'The ledger does not add up',
          hoursAgo(1).toISOString(),
        ],
      ])
    } finally {
      await t.db.delete(alerts)
    }
  })

  it('says whether the emergency stop is on', async () => {
    const caller = await person(['ops_reviewer'])
    expect((await overviewOf(caller)).emergencyStop.on).toBe(false)

    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: true,
      actor: { type: 'operator', id: 'someone' },
    })
    try {
      const { emergencyStop } = await overviewOf(caller)
      expect(emergencyStop.on).toBe(true)
      expect(emergencyStop.changedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    } finally {
      await setSwitch(t.db, {
        key: OUTBOX_PAUSED_SWITCH,
        value: false,
        actor: { type: 'operator', id: 'someone' },
      })
    }
  })
})

describe('GET /api/ops/v1/overview: who sees which count', () => {
  /** What TigerBeetle and Postgres do not agree on. Postgres alone has none. */
  const LEDGER = onPostgres ? [] : ['ledger']

  /** Every count, as a role that reads every area gets them. */
  const EVERY_COUNT = [
    'alerts',
    'approvals',
    'businessReviews',
    'conversions',
    'emergencyStop',
    'holds',
    'identityReviews',
    ...LEDGER,
    'orders',
    'outbox',
    'reconciliation',
    'transfers',
    'travelRuleReviews',
  ]

  it('covers the route, next to the one of the figures (money/)', () => {
    expect(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/overview'))
        .map((contract) => contract.operationId)
    ).toEqual(['getOpsOverview', 'getOpsMoney'])
  })

  // What each caller gets, spelled out. A change to who reads which
  // count has to change this table too.
  const BY_ROLE: Record<Role | 'no role', number | readonly string[]> = {
    customer: 403,
    ops_reviewer: EVERY_COUNT,
    ops_admin: EVERY_COUNT,
    auditor: EVERY_COUNT,
    'no role': 403,
  }

  it('has a line for every role', () => {
    expect(Object.keys(BY_ROLE).sort()).toEqual([...ROLES, 'no role'].sort())
  })

  it.each(Object.entries(BY_ROLE))('as %s', async (role, expected) => {
    const roles = role === 'no role' ? [] : [role as Role]
    const response = await call(await person(roles))

    if (expected === 403) {
      expect(response.status).toBe(403)
      expect(((await response.json()) as Problem).code).toBe('FORBIDDEN')
      return
    }
    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsOverview
    expect(Object.keys(body).sort()).toEqual(expected)
  })

  it.each<[string, Permission[], string[]]>([
    ['only the console', [], ['emergencyStop']],
    [
      'identity reviews',
      ['ops:kyc:read'],
      ['emergencyStop', 'identityReviews'],
    ],
    [
      'business reviews',
      ['ops:kyb:read'],
      ['businessReviews', 'emergencyStop'],
    ],
    ['holds', ['ops:holds:read'], ['emergencyStop', 'holds']],
    [
      'Travel Rule reviews',
      ['ops:travel-rule:read'],
      ['emergencyStop', 'travelRuleReviews'],
    ],
    ['alerts', ['ops:alerts:read'], ['alerts', 'emergencyStop']],
    ['approvals', ['ops:approvals:read'], ['approvals', 'emergencyStop']],
    ['transfers', ['ops:transfers:read'], ['emergencyStop', 'transfers']],
    ['the outbox', ['ops:outbox:read'], ['emergencyStop', 'outbox']],
    [
      'orders and conversions',
      ['ops:orders:read'],
      ['conversions', 'emergencyStop', 'orders'],
    ],
    ['reconciliation', ['ops:recon:read'], ['emergencyStop', 'reconciliation']],
    [
      'holds and the outbox',
      ['ops:holds:read', 'ops:outbox:read'],
      ['emergencyStop', 'holds', 'outbox'],
    ],
    // Permissions of other areas open no count, but for the ledger's
    [
      'users, roles, the ledger and the audit log',
      [
        'ops:users:read',
        'ops:roles:assign',
        'ops:ledger:read',
        'ops:audit:read',
      ],
      ['emergencyStop', ...LEDGER],
    ],
  ])('reads %s, and nothing more', async (_, permissions, expected) => {
    const overview = await opsOverview(t.db, {
      viewerId: 'someone',
      permissions: ['ops:console:access', ...permissions],
      now: clock,
    })
    expect(Object.keys(overview).sort()).toEqual(expected)
  })
})
