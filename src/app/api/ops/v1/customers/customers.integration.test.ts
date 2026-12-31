import { and, eq, sql } from 'drizzle-orm'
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

import type { Role } from '~domain/authz/roles'
import { ACTIONS } from '~domain/eligibility/capabilities'
import type { StepUpScope } from '~domain/step-up/policy'
import type { components } from '~lib/api/schema.gen'
import { issueGrant } from '~server/auth/step-up-grants'
import { stepUpTarget } from '~server/auth/step-up-target'
import { setRoles } from '~server/authz/roles'
import { setCustomerStatus, verifyCustomer } from '~server/customers'
import { freezeAccount } from '~server/customers/freeze'
import { REQUEST_LOCK_WAIT_MS, withTx } from '~server/db/client'
import {
  approvalRequests,
  auditLog,
  authSession,
  customers,
  kycApplications,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { LedgerUnreachableError } from '~server/ledger/errors'
import { addDestination } from '~server/transfers/destinations'
import { timelineOf } from '~server/transitions/record'
import {
  createTestAuth,
  createTestUser,
  sessionHeaders,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import {
  createTestCustomer,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { OWN_WALLET, parkedTestDeposit } from '~test/setup/test-transfer'
import { untilSomeoneWaits } from '~test/support/frozen-flows'
import { callRoute, type Ask, type Route } from '~test/support/route-caller'

import { POST as approveApproval } from '~app/api/ops/v1/approvals/[approvalId]/approve/route'
import { POST as declineApproval } from '~app/api/ops/v1/approvals/[approvalId]/decline/route'
import { GET as getApproval } from '~app/api/ops/v1/approvals/[approvalId]/route'
import { GET as listApprovals } from '~app/api/ops/v1/approvals/route'
import { GET as listBalances } from '~app/api/v1/balances/route'
import { GET as getCapabilities } from '~app/api/v1/me/capabilities/route'
import { POST as createWithdrawal } from '~app/api/v1/withdrawals/route'

import { POST as freezeCustomer } from './[customerId]/freeze/route'
import { POST as changeLevel } from './[customerId]/level/route'
import { GET as getCustomerLimits } from './[customerId]/limits/route'
import { GET as getOpsCustomer } from './[customerId]/route'
import { POST as unfreezeCustomer } from './[customerId]/unfreeze/route'
import { GET as listOpsCustomers } from './route'
import { POST as searchOpsCustomers } from './search/route'

// The customer routes of the ops console, called the way Next.js calls
// them, on a real database, with real sessions and real step-up. That
// nothing leaves a frozen account is proved next to the freeze itself, in
// src/server/customers/freeze.integration.test.ts.

/** Whether the ledger answers. */
const ledger = vi.hoisted(() => ({ isDown: false }))
vi.mock('~server/ledger/balances', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/ledger/balances')>()
  return {
    ...actual,
    balances: async (...args: Parameters<typeof actual.balances>) => {
      if (ledger.isDown) throw new LedgerUnreachableError()
      return actual.balances(...args)
    },
  }
})

type Schemas = components['schemas']
type OpsCustomer = Schemas['OpsCustomer']
type Listed = {
  customers: Schemas['OpsCustomerSummary'][]
  nextCursor: string | null
}
type Found = {
  customers: Schemas['OpsCustomerSummary'][]
  truncated: boolean
}

interface Person {
  id: string
  name: string
  email: string
  cookie: string
  sessionId: string
}
interface CustomerPerson extends Person {
  customerId: string
  user: { email: string; password: string; totpSecret?: string }
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-04-01T09:00:00.000Z')
let secondApprovalFrom: string | null = null
let riley: Person
let morgan: Person
let avery: Person

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    get secondApprovalFrom() {
      return secondApprovalFrom
    },
    now: () => clock,
  })
  riley = await staff('Riley Chen', ['ops_reviewer'])
  morgan = await staff('Morgan Diaz', ['ops_admin'])
  avery = await staff('Avery Kim', ['auditor'])
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  // Each test has a minute of its own, and so its own rate limits
  clock = new Date(clock.getTime() + 61_000)
})
afterEach(() => {
  ledger.isDown = false
  secondApprovalFrom = null
})

async function signedInAs(name: string, roles: Role[]) {
  const user = await createTestUser(testAuth, t, {
    name,
    totpSecret: `test-${crypto.randomUUID()}`,
  })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
  )
  const cookie = await signIn(testAuth, user)
  return { user, person: { ...user, cookie, ...(await sessionOf(cookie)) } }
}

const sessionOf = async (cookie: string) => {
  const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
  return { sessionId: session?.id ?? '' }
}

const staff = async (name: string, roles: Role[]): Promise<Person> =>
  (await signedInAs(name, roles)).person

/** A verified customer who is signed in, with a hundred dollars. */
async function customer(
  name = 'Jordan Lee',
  roles: Role[] = ['customer']
): Promise<CustomerPerson> {
  const { user, person } = await signedInAs(name, roles)
  const { id: customerId } = await createTestCustomer(t, { userId: user.id })
  await fundTestCustomer(t, customerId, 100_00n)
  return { ...person, customerId, user }
}

const rowOf = async (customerId: string) => {
  const [row] = await t.db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
  return row
}

/** A fresh code of this person, for this request and no other. */
async function giveCode(
  who: Person,
  scope: StepUpScope,
  request: { params: Record<string, string>; body: Record<string, unknown> },
  /** Names the code. The same one twice is the same code used again. */
  code: string = crypto.randomUUID()
) {
  return issueGrant(t.db, {
    ...stepUpTarget(scope, request),
    userId: who.id,
    sessionId: who.sessionId,
    evidence: { method: 'totp', verifiedAt: clock, reference: code },
    now: clock,
  })
}

async function answerOf<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(status)
  return body as T
}

const problemOf = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as Schemas['Problem']).code,
})

/** Lists customers. callRoute has no place for a query string. */
function list(who: Person, query: Record<string, string> = {}) {
  const url = `http://localhost:3000/api/ops/v1/customers?${new URLSearchParams(query)}`
  return listOpsCustomers(
    new Request(url, { headers: { cookie: who.cookie } }),
    { params: Promise.resolve({}) }
  )
}

const find = (who: Person, body: { search: string; limit?: number }) =>
  callRoute(searchOpsCustomers, who, { body })

const found = async (who: Person, search: string) =>
  (await answerOf<Found>(await find(who, { search }))).customers.map(
    ({ id }) => id
  )

const pageOf = (who: Person, customerId: string) =>
  callRoute(getOpsCustomer, who, { params: { customerId } })

const page = async (who: Person, customerId: string) =>
  answerOf<OpsCustomer>(await pageOf(who, customerId))

/** One of the two writes, with a code for exactly this request. */
async function act(
  route: Route,
  who: Person,
  customerId: string,
  options: { reason?: string; expectedVersion?: number; code?: boolean } & Pick<
    Ask,
    'key'
  > = {}
) {
  const isFreeze = route === freezeCustomer
  const params = { customerId }
  const body = {
    expectedVersion:
      options.expectedVersion ?? (await rowOf(customerId))?.version ?? 1,
    reason:
      options.reason ??
      (isFreeze ? 'TAKEOVER_REPORTED' : 'CUSTOMER_IDENTIFIED'),
  }
  if (options.code ?? true) {
    await giveCode(
      who,
      isFreeze ? 'ops:customer:freeze' : 'ops:customer:unfreeze',
      { params, body }
    )
  }
  return callRoute(route, who, { params, body, key: options.key })
}

const freeze = (
  ...args: Parameters<typeof act> extends [Route, ...infer Rest] ? Rest : never
) => act(freezeCustomer, ...args)
const askToGoOn = (
  ...args: Parameters<typeof act> extends [Route, ...infer Rest] ? Rest : never
) => act(unfreezeCustomer, ...args)

const requestOf = async (approvalId: string) => {
  const [row] = await t.db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, approvalId))
  return row
}

async function approve(who: Person, approvalId: string) {
  const params = { approvalId }
  const body = { expectedVersion: (await requestOf(approvalId)).version }
  await giveCode(who, 'ops:approval:decide', { params, body })
  return callRoute(approveApproval, who, { params, body })
}

/** Frozen by Riley, asked for by Morgan, approved by Riley. */
async function frozenAndBack(customerId: string) {
  await answerOf(await freeze(riley, customerId))
  const { approvalId } = await answerOf<{ approvalId: string }>(
    await askToGoOn(morgan, customerId),
    202
  )
  await answerOf(await approve(riley, approvalId))
}

const auditOf = (entityId: string, action: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)))
    .orderBy(auditLog.id)

describe('who may', () => {
  it.each<[string, () => Person, number[]]>([
    ['a reviewer', () => riley, [200, 200, 200, 403]],
    ['an admin', () => morgan, [200, 200, 200, 202]],
    ['an auditor', () => avery, [200, 200, 403, 403]],
  ])('%s finds, opens, freezes and asks', async (_, who, expected) => {
    const active = await customer()
    const frozen = await customer()
    await answerOf(await freeze(riley, frozen.customerId))
    const answers = [
      await list(who()),
      await pageOf(who(), active.customerId),
      await freeze(who(), active.customerId),
      await askToGoOn(who(), frozen.customerId),
    ]
    expect(answers.map(({ status }) => status)).toEqual(expected)
  })

  it('is nobody without a staff role', async () => {
    const jordan = await customer()
    const other = await customer()
    for (const response of [
      await list(jordan),
      await pageOf(jordan, other.customerId),
      await freeze(jordan, other.customerId),
      await askToGoOn(jordan, other.customerId),
    ]) {
      expect(await problemOf(response)).toEqual({
        status: 403,
        code: 'FORBIDDEN',
      })
    }
    expect((await rowOf(other.customerId)).status).toBe('active')
  })

  it('is never the customer, to whom their own record does not exist', async () => {
    const own = await customer('Robin Hale', ['customer', 'ops_admin'])
    expect(await found(own, own.customerId)).toEqual([])
    expect(await found(own, own.email)).toEqual([])
    expect(await found(own, 'Robin')).toEqual([])
    const { customers: listed } = await answerOf<Listed>(
      await list(own, { limit: '100' })
    )
    expect(listed.map(({ id }) => id)).not.toContain(own.customerId)
    for (const response of [
      await pageOf(own, own.customerId),
      await freeze(own, own.customerId),
      await askToGoOn(own, own.customerId),
    ]) {
      expect(await problemOf(response)).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      })
    }
    expect((await rowOf(own.customerId)).status).toBe('active')
    // To somebody else on staff it is a record like any other
    expect(await found(morgan, own.email)).toEqual([own.customerId])
  })
})

describe('finding a customer', () => {
  it('takes an id, a whole address in any case, and the start of a name', async () => {
    const { customerId, email } = await customer('Philippa Quennell-Marsh')
    for (const search of [
      customerId,
      customerId.toUpperCase(),
      email,
      ` ${email.toUpperCase()} `,
      'phil',
      'PHILIPPA quen',
      'marsh phi',
    ]) {
      expect(await found(riley, search), search).toEqual([customerId])
    }
    for (const search of [
      email.slice(1),
      email.replace('@example.org', '@example.com'),
      'ilippa',
      'phil jones',
      crypto.randomUUID(),
    ]) {
      expect(await found(riley, search), search).toEqual([])
    }
  })

  it('says what to type when it is too little', async () => {
    for (const search of ['ph', '@example.org', 'a@', '...']) {
      const response = await find(riley, { search })
      const problem = await answerOf<Schemas['Problem']>(response, 422)
      expect(problem.errors).toEqual([
        {
          path: 'search',
          message: expect.stringContaining('at least 3 letters'),
        },
      ])
    }
  })

  it('finds no user who is not a customer', async () => {
    expect(await found(morgan, riley.email)).toEqual([])
    expect(await found(morgan, 'Riley Chen')).toEqual([])
  })

  it('sorts a name that many share, and says when there are more', async () => {
    const ids = []
    for (const first of ['Cleo', 'Ada', 'Bea']) {
      ids.push((await customer(`${first} Zanzottera`)).customerId)
    }
    const all = await answerOf<Found>(await find(riley, { search: 'zanz' }))
    expect(all.customers.map(({ name }) => name)).toEqual([
      'Ada Zanzottera',
      'Bea Zanzottera',
      'Cleo Zanzottera',
    ])
    expect(all.truncated).toBe(false)
    const two = await answerOf<Found>(
      await find(riley, { search: 'zanz', limit: 2 })
    )
    expect(two.customers).toHaveLength(2)
    expect(two.truncated).toBe(true)
    expect(all.customers.map(({ id }) => id).sort()).toEqual(ids.sort())
  })

  it('lists everybody, the newest first, a page at a time', async () => {
    const made: string[] = []
    for (let count = 0; count < 5; count += 1) {
      clock = new Date(clock.getTime() + 1)
      made.unshift((await customer()).customerId)
    }
    const seen: string[] = []
    let cursor: string | null = null
    for (let pages = 0; pages < 50; pages += 1) {
      const answer: Listed = await answerOf<Listed>(
        await list(riley, { limit: '2', ...(cursor && { cursor }) })
      )
      seen.push(...answer.customers.map(({ id }) => id))
      cursor = answer.nextCursor
      if (!cursor) break
      clock = new Date(clock.getTime() + 2_000)
    }
    expect(seen.slice(0, 5)).toEqual(made)
    const rows = await t.db.select({ id: customers.id }).from(customers)
    expect(seen).toHaveLength(rows.length)
    expect(new Set(seen).size).toBe(rows.length)
  })

  it('lists the frozen ones alone, with a cursor of their own', async () => {
    const ids: string[] = []
    for (let count = 0; count < 2; count += 1) {
      clock = new Date(clock.getTime() + 1)
      const { customerId } = await customer()
      await answerOf(await freeze(riley, customerId))
      ids.unshift(customerId)
    }
    const first = await answerOf<Listed>(
      await list(avery, { status: 'restricted', limit: '1' })
    )
    expect(first.customers).toMatchObject([
      { id: ids[0], status: 'restricted' },
    ])
    const cursor = first.nextCursor!
    const next = await answerOf<Listed>(
      await list(avery, { status: 'restricted', limit: '1', cursor })
    )
    expect(next.customers.map(({ id }) => id)).toEqual([ids[1]])
    expect(await problemOf(await list(avery, { cursor }))).toEqual({
      status: 422,
      code: 'VALIDATION_FAILED',
    })
  })
})

describe('the page of a customer', () => {
  it('has what left in the past, however much was asked for since', async () => {
    const { customerId } = await customer()
    // Three that left, and ten after them that wait for a person
    for (let n = 1; n <= 13; n += 1) {
      const [state, parkedFrom] =
        n <= 3 ? ['settled', null] : ['parked', 'submitting']
      const at = new Date(clock.getTime() - (20 - n) * 60_000)
      await t.pool.query(
        `insert into transfers (customer_id, kind, rail, asset, amount, state,
             parked_from, parked_at, funding_source_id, created_at, settled_at)
         values ($1, 'withdrawal', 'bank', 'USD', $2, $3, $4, $5,
             'fs_demo_checking', $6, $7)`,
        [
          customerId,
          n * 100_00,
          state,
          parkedFrom,
          parkedFrom && at,
          at,
          parkedFrom ? null : at,
        ]
      )
    }
    const { latest, underWay } = await page(morgan, customerId)
    expect(underWay.transfers).toHaveLength(10)
    expect(latest.transfers!.map(({ amount }) => amount)).toEqual([
      '300.00',
      '200.00',
      '100.00',
    ])
  })

  it('says whether they are politically exposed, as their latest application has it', async () => {
    const { customerId } = await customer()
    const answered = async (
      state: 'expired' | 'approved',
      politicallyExposed: boolean
    ) => {
      clock = new Date(clock.getTime() + 1)
      await t.db.insert(kycApplications).values({
        customerId,
        state,
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed,
        createdAt: clock,
      })
      return (await page(riley, customerId)).application
    }
    expect(await answered('expired', false)).toMatchObject({
      politicallyExposed: false,
    })
    expect(await answered('approved', true)).toMatchObject({
      type: 'kyc',
      state: 'approved',
      politicallyExposed: true,
    })
  })

  it('is everything about them, and says what a freeze would do', async () => {
    const jordan = await customer('Jordan Lee')
    const { customerId } = jordan
    await fundTestShares(t, customerId, 2_000_000n)
    const order = await placeTestOrder(t, {
      now: clock,
      customerId,
      price: 'never',
      stuck: false,
    })
    const conversion = await submitTestConversion(t, {
      now: clock,
      customerId,
      stuck: false,
    })
    const deposit = await parkedTestDeposit(t, { customerId })
    const hold = await openTestHold(t, { customerId })
    await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'Ledger wallet',
        address: '0x52908400098527886E0F7030069857D2E4169EE7',
        details: OWN_WALLET,
        actor: { type: 'system' },
        now: clock,
        coolOffHours: 0,
      })
    )

    const body = await page(morgan, customerId)
    expect(body).toMatchObject({
      id: customerId,
      kind: 'person',
      status: 'active',
      name: 'Jordan Lee',
      email: jordan.email,
      user: { id: jordan.id, name: 'Jordan Lee', secondFactor: true },
      frozen: null,
      application: null,
      capabilities: {
        deposit: { allowed: true },
        withdraw: { allowed: true },
      },
      holds: [{ id: hold.id, state: 'open' }],
      addresses: [
        { label: 'Ledger wallet', address: '0x5290...9EE7', usable: true },
      ],
      timeline: [{ state: 'active', title: 'Opened', tone: 'done' }],
      approval: { needed: false, pending: null },
      actions: {
        freeze: { allowed: true },
        unfreeze: { allowed: false, reason: 'CUSTOMER_NOT_FROZEN' },
      },
    })
    expect(body.underWay).toMatchObject({
      transfers: [
        { transfer: { id: deposit.id }, freeze: { effect: 'stays' } },
      ],
      orders: [{ order: { id: order.id }, freeze: { effect: 'stops' } }],
      conversions: [
        { conversion: { id: conversion.id }, freeze: { effect: 'stays' } },
      ],
    })
    // None of it has ended
    expect(body.latest).toEqual({ transfers: [], orders: [], conversions: [] })

    // The amounts are the ones the customer's own app shows
    const own = await answerOf<{ balances: Schemas['Balance'][] }>(
      await callRoute(listBalances, jordan)
    )
    expect(body.money?.positions).toHaveLength(own.balances.length)
    for (const { asset, available, locked } of own.balances) {
      expect(body.money?.positions).toContainEqual(
        expect.objectContaining({ asset, available, locked })
      )
    }
    const values = body.money!.positions.map(({ value }) => Number(value))
    expect(Number(body.money?.total)).toBeCloseTo(
      values.reduce((all, value) => all + value, 0),
      2
    )
  })

  it('leaves the audit trail to those who read the audit log', async () => {
    const { customerId } = await customer()
    expect((await page(riley, customerId)).auditTrail).toBeNull()
    expect((await page(avery, customerId)).auditTrail).not.toBeNull()
  })

  it('answers 404 for an id nobody has', async () => {
    expect(await problemOf(await pageOf(riley, crypto.randomUUID()))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    })
  })

  it('writes down who looked, once an hour for each', async () => {
    const { customerId } = await customer()
    await page(riley, customerId)
    await page(riley, customerId)
    await page(avery, customerId)
    const views = () => auditOf(customerId, 'customers.customer.viewed')
    expect((await views()).map(({ actorId }) => actorId)).toEqual([
      riley.id,
      avery.id,
    ])
    // It is in the log alone: the trail of the page is about the account
    const { auditTrail } = await page(avery, customerId)
    expect(auditTrail).toEqual({ entries: [], truncated: false })
    // The log cannot be changed, so an old look is one written as old
    const { customerId: other } = await customer()
    await t.db.insert(auditLog).values({
      at: sql`now() - interval '61 minutes'`,
      actorType: 'operator',
      actorId: riley.id,
      action: 'customers.customer.viewed',
      entityType: 'customer',
      entityId: other,
      severity: 'info',
      trigger: 'api',
    })
    await page(riley, other)
    expect(await auditOf(other, 'customers.customer.viewed')).toHaveLength(2)
  })

  it('and a freeze go on without the ledger', async () => {
    const { customerId } = await customer()
    ledger.isDown = true
    const body = await page(riley, customerId)
    expect(body.money).toBeNull()
    expect(body.actions.freeze).toEqual({ allowed: true })
    await answerOf(await freeze(riley, customerId))
    expect((await rowOf(customerId)).status).toBe('restricted')
  })
})

describe('freezing', () => {
  it('waits for a payment that is being handed over, longer than another request would', async () => {
    const { customerId } = await customer()
    let isHeld = () => {}
    const locked = new Promise<void>((resolve) => (isHeld = resolve))
    const handOver = withTx(t.db, async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM customers WHERE id = ${customerId} FOR UPDATE`
      )
      isHeld()
      await tx.execute(sql`SELECT pg_sleep(${REQUEST_LOCK_WAIT_MS / 1000 + 1})`)
    })
    await locked
    await answerOf(await freeze(riley, customerId))
    await handOver
    expect((await rowOf(customerId)).status).toBe('restricted')
  })

  it('stops the customer, ends every session and writes it all down', async () => {
    const jordan = await customer()
    const { customerId } = jordan
    const phone = await signIn(testAuth, jordan.user)
    const payout = {
      params: {},
      body: { amount: '5.00', fundingSourceId: 'fs_demo_checking' },
    }
    expect(
      await giveCode(jordan, 'withdrawal:create', payout, 'the code of 9:41')
    ).toMatchObject({ issued: true })
    const answer = await answerOf<{
      customer: Schemas['OpsCustomerSummary']
      sessionsEnded: number
      underWay: Schemas['CustomerUnderWay']
    }>(await freeze(riley, customerId))
    expect(answer).toMatchObject({
      customer: { id: customerId, status: 'restricted', name: 'Jordan Lee' },
      sessionsEnded: 2,
      underWay: { transfers: [], orders: [], conversions: [] },
    })

    const row = await rowOf(customerId)
    expect(row).toMatchObject({ status: 'restricted', freezes: 1 })
    expect(answer.customer.version).toBe(row.version)
    const moves = await timelineOf(t.db, 'customer', customerId)
    expect(moves.at(-1)).toMatchObject({
      fromState: 'active',
      toState: 'restricted',
      reason: 'TAKEOVER_REPORTED',
      actorType: 'operator',
      actorId: riley.id,
    })
    expect(
      await auditOf(customerId, 'customers.customer.status_changed')
    ).toMatchObject([
      {
        severity: 'critical',
        actorId: riley.id,
        before: { status: 'active' },
        after: { status: 'restricted', reason: 'TAKEOVER_REPORTED' },
      },
    ])
    expect(await auditOf(jordan.id, 'auth.sessions.revoked')).toMatchObject([
      { actorId: riley.id, after: { revoked: 2, customerId } },
    ])

    // An old session is over, wherever it was open, and so is a code
    for (const cookie of [jordan.cookie, phone]) {
      expect(
        await problemOf(await callRoute(listBalances, { ...jordan, cookie }))
      ).toEqual({ status: 401, code: 'UNAUTHENTICATED' })
    }
    // Also for whoever has the password and signs in once more with it
    const again = await sessionOf(await signIn(testAuth, jordan.user))
    expect(
      await giveCode(
        { ...jordan, ...again },
        'withdrawal:create',
        payout,
        'the code of 9:41'
      )
    ).toEqual({ issued: false, reason: 'replayed' })
  })

  it('lets the customer sign in again, to see everything and move nothing', async () => {
    const jordan = await customer()
    await answerOf(await freeze(riley, jordan.customerId))
    const cookie = await signIn(testAuth, jordan.user)
    const back = { ...jordan, cookie, ...(await sessionOf(cookie)) }
    await answerOf(await callRoute(listBalances, back))
    const { capabilities } = await answerOf<{
      capabilities: Record<string, unknown>
    }>(await callRoute(getCapabilities, back))
    for (const action of ACTIONS) {
      expect(capabilities[action]).toEqual({
        allowed: false,
        reason: 'ACCOUNT_RESTRICTED',
      })
    }
    const body = { amount: '5.00', fundingSourceId: 'fs_demo_checking' }
    await giveCode(back, 'withdrawal:create', { params: {}, body })
    const refused = await answerOf<Schemas['Problem']>(
      await callRoute(createWithdrawal, back, { body }),
      403
    )
    expect(refused).toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
      detail:
        'Your account is paused. You can see everything and move nothing. Contact support.',
    })
    // Not why, in anything the customer reads
    expect(JSON.stringify([capabilities, refused])).not.toMatch(/takeover/i)
  })

  it('needs a fresh code, for this account and this reason', async () => {
    const jordan = await customer()
    const { customerId } = jordan
    const other = await customer()
    const refused = { status: 403, code: 'STEP_UP_REQUIRED' }
    expect(
      await problemOf(await freeze(riley, customerId, { code: false }))
    ).toEqual(refused)
    await giveCode(riley, 'ops:customer:freeze', {
      params: { customerId: other.customerId },
      body: { expectedVersion: 1, reason: 'TAKEOVER_REPORTED' },
    })
    await giveCode(riley, 'ops:customer:freeze', {
      params: { customerId },
      body: {
        expectedVersion: (await rowOf(customerId)).version,
        reason: 'CUSTOMER_ASKED',
      },
    })
    expect(
      await problemOf(await freeze(riley, customerId, { code: false }))
    ).toEqual(refused)
    expect((await rowOf(customerId)).status).toBe('active')
  })

  it('is for the record the person looked at', async () => {
    const { customerId } = await customer()
    const { version } = await page(riley, customerId)
    await withTx(t.db, (tx) =>
      setCustomerStatus(tx, {
        customerId,
        status: 'closed',
        actor: { type: 'system' },
      })
    )
    expect(
      await problemOf(
        await freeze(riley, customerId, { expectedVersion: version })
      )
    ).toEqual({ status: 409, code: 'STALE_RECORD' })
    expect(await problemOf(await freeze(riley, customerId))).toEqual({
      status: 409,
      code: 'CUSTOMER_CLOSED',
    })
  })

  it('happens once, however often it is asked for', async () => {
    const { customerId } = await customer()
    const { version: expectedVersion } = await rowOf(customerId)
    const key = crypto.randomUUID()
    const first = await freeze(riley, customerId, { key })
    const again = await freeze(riley, customerId, { key, expectedVersion })
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(await problemOf(await freeze(morgan, customerId))).toEqual({
      status: 409,
      code: 'CUSTOMER_FROZEN',
    })

    const { customerId: raced } = await customer()
    const answers = await Promise.all([
      freeze(riley, raced),
      freeze(morgan, raced),
    ])
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409])
    for (const id of [customerId, raced]) {
      expect((await rowOf(id)).freezes).toBe(1)
    }
  })

  it('does not get stuck with a request that is spending its code', async () => {
    const jordan = await customer()
    const body = { amount: '5.00', fundingSourceId: 'fs_demo_checking' }
    await giveCode(jordan, 'withdrawal:create', { params: {}, body })
    // The freeze holds the customer. The request holds its code, and waits
    // for the customer. Then the freeze ends the codes
    const client = await t.pool.connect()
    let asking: Promise<Response>
    let freezing: Promise<Response>
    try {
      await client.query('begin')
      await client.query('lock table state_transitions in share mode')
      freezing = freeze(riley, jordan.customerId)
      await untilSomeoneWaits(t, 1)
      asking = callRoute(createWithdrawal, jordan, { body })
      await untilSomeoneWaits(t, 2)
    } finally {
      await client.query('commit')
      client.release()
    }
    await answerOf(await freezing)
    expect(await problemOf(await asking)).toEqual({
      status: 403,
      code: 'ACCOUNT_RESTRICTED',
    })
    const open = await t.db
      .select()
      .from(authSession)
      .where(eq(authSession.userId, jordan.id))
    expect(open).toEqual([])
  })

  it('by a rule does the same, and once', async () => {
    const jordan = await customer()
    const freezeBySystem = () =>
      withTx(t.db, (tx) =>
        freezeAccount(tx, {
          customerId: jordan.customerId,
          reason: 'MISUSE_SUSPECTED',
          actor: { type: 'system' },
          auth: testAuth.adapter,
        })
      )
    expect(await freezeBySystem()).toMatchObject({ sessionsEnded: 1 })
    expect(await freezeBySystem()).toMatchObject({ sessionsEnded: 0 })
    expect((await rowOf(jordan.customerId)).freezes).toBe(1)
    const { frozen, timeline } = await page(riley, jordan.customerId)
    expect(frozen).toMatchObject({
      reasonLabel: 'The account may be misused',
      by: null,
    })
    expect(timeline.at(-1)).toMatchObject({
      title: 'Frozen',
      description: 'The account may be misused.',
      tone: 'attention',
    })
  })
})

describe('letting a frozen account go on', () => {
  it('waits next to a request about the limits of the same customer', async () => {
    secondApprovalFrom = '1000'
    const { customerId } = await customer()
    const params = { customerId }
    const body = {
      to: 'raised',
      note: 'FUNDS_CONFIRMED',
      expectedVersion: 0,
    }
    await giveCode(morgan, 'ops:limits:change', { params, body })
    const raise = await answerOf<Schemas['CustomerLimits']>(
      await callRoute(changeLevel, morgan, { params, body }),
      202
    )
    await answerOf(await freeze(riley, customerId))
    const { approvalId } = await answerOf<{ approvalId: string }>(
      await askToGoOn(morgan, customerId),
      202
    )

    // Each page shows the request that is its own
    expect(raise.approval.pending?.id).not.toBe(approvalId)
    expect((await page(riley, customerId)).approval.pending?.id).toBe(
      approvalId
    )
    const limits = await answerOf<Schemas['CustomerLimits']>(
      await callRoute(getCustomerLimits, riley, { params })
    )
    expect(limits.approval.pending?.id).toBe(raise.approval.pending?.id)

    // And approving one leaves the other waiting
    await answerOf(await approve(riley, approvalId))
    expect((await requestOf(raise.approval.pending!.id)).state).toBe('pending')
  })

  it('takes one admin who asks and somebody else who approves', async () => {
    const jordan = await customer()
    const { customerId } = jordan
    await answerOf(await freeze(riley, customerId))
    // Whoever was in there signs in again
    await signIn(testAuth, jordan.user)

    const { approvalId, customer: still } = await answerOf<{
      approvalId: string
      customer: Schemas['OpsCustomerSummary']
    }>(await askToGoOn(morgan, customerId), 202)
    expect(still.status).toBe('restricted')
    expect(await page(riley, customerId)).toMatchObject({
      status: 'restricted',
      frozen: {
        reason: 'TAKEOVER_REPORTED',
        reasonLabel: 'The customer says it was not them',
        by: { id: riley.id, name: 'Riley Chen' },
      },
      approval: {
        needed: true,
        pending: { id: approvalId, requestedBy: { name: 'Morgan Diaz' } },
      },
    })
    expect(await problemOf(await askToGoOn(morgan, customerId))).toEqual({
      status: 409,
      code: 'APPROVAL_PENDING',
    })

    const request = await answerOf<Schemas['Approval']>(
      await callRoute(getApproval, riley, { params: { approvalId } })
    )
    expect(request).toMatchObject({
      action: 'customer.unfreeze',
      title: 'Unfreeze an account',
      noteLabel: 'We reached the customer and know it is them',
      warning: expect.stringContaining('only the customer can sign in'),
      asset: null,
      amount: null,
      customerId,
      aboutName: 'Jordan Lee',
      subject: { type: 'customer', id: customerId },
      actions: { approve: { allowed: true } },
    })
    const waiting = await answerOf<{ approvals: { id: string }[] }>(
      await callRoute(listApprovals, riley)
    )
    expect(waiting.approvals.map(({ id }) => id)).toContain(approvalId)

    // The one who asked is not the second person
    expect(await problemOf(await approve(morgan, approvalId))).toEqual({
      status: 403,
      code: 'APPROVAL_OWN_REQUEST',
    })
    expect((await rowOf(customerId)).status).toBe('restricted')

    await answerOf(await approve(riley, approvalId))
    expect(await rowOf(customerId)).toMatchObject({
      status: 'active',
      freezes: 1,
    })
    const body = await page(avery, customerId)
    expect(body).toMatchObject({
      frozen: null,
      approval: { needed: false, pending: null },
    })
    expect(body.timeline.map(({ title }) => title)).toEqual([
      'Opened',
      'Frozen',
      'Unfrozen',
    ])
    expect(body.timeline.at(-1)?.description).toBe(
      'We reached the customer and know it is them. Asked for by Morgan Diaz, approved by Riley Chen.'
    )
    expect(
      (await auditOf(customerId, 'customers.customer.status_changed')).at(-1)
    ).toMatchObject({
      severity: 'critical',
      actorId: riley.id,
      after: { status: 'active', approvalId, requestedBy: morgan.id },
    })
    // Every session of the frozen time is over too
    const open = await t.db
      .select()
      .from(authSession)
      .where(eq(authSession.userId, jordan.id))
    expect(open).toEqual([])
  })

  it.each(['0', '100.00', null])(
    'takes two with SECOND_APPROVAL_FROM at %s',
    async (from) => {
      secondApprovalFrom = from
      const { customerId } = await customer()
      await answerOf(await freeze(riley, customerId))
      await answerOf(await askToGoOn(morgan, customerId), 202)
      expect((await rowOf(customerId)).status).toBe('restricted')
    }
  )

  it('is not approved by the customer, or by somebody who only reads', async () => {
    const own = await customer('Robin Hale', ['customer', 'ops_reviewer'])
    await answerOf(await freeze(riley, own.customerId))
    const cookie = await signIn(testAuth, own.user)
    const back = { ...own, cookie, ...(await sessionOf(cookie)) }
    const { approvalId } = await answerOf<{ approvalId: string }>(
      await askToGoOn(morgan, own.customerId),
      202
    )
    expect(await problemOf(await approve(back, approvalId))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    })
    expect(await problemOf(await approve(avery, approvalId))).toEqual({
      status: 403,
      code: 'FORBIDDEN',
    })
    expect((await rowOf(own.customerId)).status).toBe('restricted')
  })

  it('is refused for an account that is not frozen', async () => {
    const { customerId } = await customer()
    expect(await problemOf(await askToGoOn(morgan, customerId))).toEqual({
      status: 409,
      code: 'CUSTOMER_NOT_FROZEN',
    })
  })

  it('stays frozen when the second person declines', async () => {
    const { customerId } = await customer()
    await answerOf(await freeze(riley, customerId))
    const { approvalId } = await answerOf<{ approvalId: string }>(
      await askToGoOn(morgan, customerId),
      202
    )
    await answerOf(
      await callRoute(declineApproval, riley, {
        params: { approvalId },
        body: { expectedVersion: 1 },
      })
    )
    expect((await rowOf(customerId)).status).toBe('restricted')
    expect((await page(morgan, customerId)).approval.pending).toBeNull()
    await answerOf(await askToGoOn(morgan, customerId), 202)
  })

  it('has to be asked for again when the customer changed meanwhile', async () => {
    const { customerId } = await customer()
    await answerOf(await freeze(riley, customerId))
    const { approvalId } = await answerOf<{ approvalId: string }>(
      await askToGoOn(morgan, customerId),
      202
    )
    await withTx(t.db, (tx) =>
      setCustomerStatus(tx, {
        customerId,
        status: 'closed',
        actor: { type: 'system' },
      })
    )
    expect(await problemOf(await approve(riley, approvalId))).toEqual({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    expect((await rowOf(customerId)).status).toBe('closed')
  })

  it('falls with the role of the admin who asked', async () => {
    const admin = await staff('Quinn Abara', ['ops_admin'])
    const { customerId } = await customer()
    await answerOf(await freeze(riley, customerId))
    const { approvalId } = await answerOf<{ approvalId: string }>(
      await askToGoOn(admin, customerId),
      202
    )
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: admin.id, roles: ['auditor'], grantedBy: 'test' })
    )
    expect(await problemOf(await approve(riley, approvalId))).toEqual({
      status: 409,
      code: 'APPROVAL_REQUESTER_NOT_PERMITTED',
    })
    expect((await rowOf(customerId)).status).toBe('restricted')
  })

  it('counts each freeze', async () => {
    const { customerId } = await customer()
    await frozenAndBack(customerId)
    await frozenAndBack(customerId)
    expect(await rowOf(customerId)).toMatchObject({
      status: 'active',
      freezes: 2,
    })
  })
})

it('keeps a verification of a frozen customer from letting them go on', async () => {
  const { customerId } = await customer()
  await answerOf(await freeze(riley, customerId))
  await t.db
    .update(customers)
    .set({ verifiedAt: null })
    .where(eq(customers.id, customerId))
  await withTx(t.db, (tx) =>
    verifyCustomer(tx, { customerId, actor: { type: 'system' } })
  )
  expect(await rowOf(customerId)).toMatchObject({
    status: 'restricted',
    freezes: 1,
  })
})
