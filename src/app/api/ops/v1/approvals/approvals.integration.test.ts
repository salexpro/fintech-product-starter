import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { formatDecimal } from '~domain/money/decimal'
import type { StepUpScope } from '~domain/step-up/policy'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { rolesOf, setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import {
  approvalRequests,
  auditLog,
  outboxEvents,
  screeningHolds,
  stepUpGrants,
  transfers,
  travelRuleRecords,
  userRoles,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { issueGrant } from '~server/auth/step-up-grants'
import { setRouteRuntime } from '~server/http/runtime'
import { approvalSweeper } from '~server/approvals/sweeper'
import { countPendingApprovals } from '~server/approvals/ops-read'
import { clearForPayout } from '~server/transfers/clear'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import {
  lockTransfer,
  moveTransfer,
  parkTransfer,
  settleTransfer,
} from '~server/transfers/moves'
import { depositInitiated } from '~domain/ledger/templates'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'
import { openTestHold } from '~test/setup/test-hold'
import { parkedTestDeposit, reviewedTestSend } from '~test/setup/test-transfer'
import { pgError } from '~test/setup/pg-error'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { POST as rejectHold } from '../holds/[holdId]/reject/route'
import { POST as releaseHold } from '../holds/[holdId]/release/route'
import { GET as getHold } from '../holds/[holdId]/route'
import { POST as resolveTransfer } from '../transfers/[transferId]/resolve/route'
import { GET as getOpsTransfer } from '../transfers/[transferId]/route'
import { POST as approveTravelRule } from '../travel-rule/[transferId]/approve/route'
import { GET as getTravelRule } from '../travel-rule/[transferId]/route'
import { POST as assignRoles } from '../users/[userId]/roles/route'
import { POST as approveApproval } from './[approvalId]/approve/route'
import { POST as declineApproval } from './[approvalId]/decline/route'
import { GET as getApproval } from './[approvalId]/route'
import { GET as listApprovals } from './route'

// A second person's approval, through the routes, on a real database.
// Every action that can need one is asked for by one person and
// confirmed by another, and every way round it is tried.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type Approval = components['schemas']['Approval']

const handlers = {
  approveApproval,
  approveTravelRule,
  assignRoles,
  declineApproval,
  getApproval,
  getHold,
  getOpsTransfer,
  getTravelRule,
  listApprovals,
  rejectHold,
  releaseHold,
  resolveTransfer,
} as Record<string, Handler>

interface Person {
  id: string
  sessionId: string
  headers: Headers
}

let t: TestDb
let memory: MemoryAuth
let clock = new Date('2026-03-06T17:00:00.000Z')
let from: string | null = '0'
let enforcement: 'on' | 'off' = 'on'

/** An admin and a reviewer: the smallest team that works. */
let morgan: Person
let riley: Person

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  memory = createMemoryAuth()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    get stepUpEnforcement() {
      return enforcement
    },
    get secondApprovalFrom() {
      return from
    },
    now: () => clock,
  })
  morgan = await person(['ops_admin'])
  riley = await person(['ops_reviewer'])
})
afterEach(() => {
  from = '0'
  enforcement = 'on'
  // Each test has a minute of its own, and so its own rate limits
  clock = new Date(clock.getTime() + 61_000)
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const setRolesOf = (userId: string, roles: Role[]) =>
  withTx(t.db, (tx) => setRoles(tx, { userId, roles, grantedBy: 'test' }))

async function person(roles: Role[]): Promise<Person> {
  const user = memory.addUser()
  await setRolesOf(user.id, roles)
  const { headers, session } = memory.signIn(user.id)
  return { id: user.id, sessionId: session.id, headers }
}

function call(
  operationId: string,
  who: Person,
  options: {
    params?: Record<string, string>
    body?: unknown
    key?: string
  } = {}
): Promise<Response> {
  const contract = contracts.find((c) => c.operationId === operationId)!
  const headers = new Headers(who.headers)
  headers.set('origin', 'http://localhost:3000')
  if (options.body) headers.set('content-type', 'application/json')
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  return handlers[operationId](
    new Request(`http://localhost:3000${path}`, {
      method: contract.method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

/** A fresh proof for one scope, as the step-up route would record it. */
async function verify(who: Person, scope: StepUpScope) {
  const { issued } = await issueGrant(t.db, {
    userId: who.id,
    sessionId: who.sessionId,
    scope,
    evidence: {
      method: 'totp',
      verifiedAt: clock,
      reference: crypto.randomUUID(),
    },
    now: clock,
  })
  expect(issued).toBe(true)
}

const problemOf = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as Problem).code,
})

const release = async (who: Person, hold: { id: string; version: number }) => {
  await verify(who, 'ops:hold:release')
  return call('releaseHold', who, {
    params: { holdId: hold.id },
    body: { expectedVersion: hold.version },
  })
}

const resolve = async (
  who: Person,
  transfer: { id: string; version: number },
  to = 'failed'
) => {
  await verify(who, 'ops:transfer:resolve')
  return call('resolveTransfer', who, {
    params: { transferId: transfer.id },
    body: {
      to,
      note: 'CONFIRMED_WITH_BANK',
      expectedVersion: transfer.version,
    },
  })
}

const giveRoles = async (who: Person, userId: string, roles: Role[]) => {
  await verify(who, 'ops:role:assign')
  return call('assignRoles', who, { params: { userId }, body: { roles } })
}

const approve = async (who: Person, id: string, expectedVersion = 1) => {
  if (enforcement === 'on') await verify(who, 'ops:approval:decide')
  return call('approveApproval', who, {
    params: { approvalId: id },
    body: { expectedVersion },
  })
}
const decline = (who: Person, id: string, expectedVersion = 1) =>
  call('declineApproval', who, {
    params: { approvalId: id },
    body: { expectedVersion },
  })

/** The request that waits for a record. */
async function pendingFor(subjectId: string): Promise<string> {
  const [row] = await t.db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.subjectId, subjectId),
        eq(approvalRequests.state, 'pending')
      )
    )
  expect(row).toBeDefined()
  return row.id
}
const rowOf = async (id: string) =>
  (
    await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, id))
  )[0]
const holdRow = async (id: string) =>
  (await t.db.select().from(screeningHolds).where(eq(screeningHolds.id, id)))[0]
const releasesOf = (subjectId: string) =>
  t.db.$count(outboxEvents, eq(outboxEvents.aggregateId, subjectId))
const auditOf = (entityId: string, action: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(eq(auditLog.entityId, entityId), sql`${auditLog.action} = ${action}`)
    )

/** An open hold whose release a person has asked for. */
async function askedRelease(who = riley) {
  const hold = await openTestHold(t)
  const response = await release(who, hold)
  expect(response.status).toBe(202)
  return { hold, id: await pendingFor(hold.id) }
}

/** Each action that can need a second person, from one table. */
const ACTIONS = [
  {
    name: 'a hold',
    async ask() {
      const hold = await openTestHold(t)
      return {
        id: hold.id,
        answer: await release(morgan, hold),
        done: async () => (await holdRow(hold.id)).state === 'released',
        audit: 'compliance.hold.released',
        read: async () =>
          call('getHold', riley, { params: { holdId: hold.id } }),
      }
    },
  },
  {
    name: 'a parked transfer',
    async ask() {
      const transfer = await parkedTestDeposit(t)
      const params = { transferId: transfer.id }
      return {
        id: transfer.id,
        answer: await resolve(morgan, transfer),
        done: async () =>
          (
            await t.db
              .select()
              .from(transfers)
              .where(eq(transfers.id, transfer.id))
          )[0].state === 'failed',
        audit: 'transfers.transfer.unparked',
        read: async () => call('getOpsTransfer', riley, { params }),
      }
    },
  },
  {
    name: 'a Travel Rule record',
    async ask() {
      const send = await reviewedTestSend(t)
      const params = { transferId: send.id }
      await verify(morgan, 'ops:travel-rule:approve')
      return {
        id: send.id,
        answer: await call('approveTravelRule', morgan, {
          params,
          body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 2 },
        }),
        done: async () =>
          (
            await t.db
              .select()
              .from(travelRuleRecords)
              .where(eq(travelRuleRecords.transferId, send.id))
          )[0].state === 'satisfied',
        audit: 'transfers.travel_rule.approved',
        read: async () => call('getTravelRule', riley, { params }),
      }
    },
  },
  {
    name: 'a staff role',
    async ask() {
      const { id } = await person([])
      return {
        id,
        answer: await giveRoles(morgan, id, ['ops_reviewer']),
        done: async () => (await rolesOf(t.db, id)).join() === 'ops_reviewer',
        audit: 'authz.roles.changed',
        read: null,
      }
    },
  },
]

describe.each(ACTIONS)('$name', ({ ask }) => {
  it('waits for a second person, and is done once they approve', async () => {
    const { id, answer, done, audit, read } = await ask()
    expect(answer.status).toBe(202)
    expect(await done()).toBe(false)
    expect(await auditOf(id, audit)).toHaveLength(0)
    const approvalId = await pendingFor(id)

    // The person who asked cannot, whatever code they enter
    expect(await problemOf(await approve(morgan, approvalId))).toEqual({
      status: 403,
      code: 'APPROVAL_OWN_REQUEST',
    })
    expect(await done()).toBe(false)

    const approved = await approve(riley, approvalId)
    expect(approved.status).toBe(200)
    expect(await approved.json()).toMatchObject({
      state: 'approved',
      requestedBy: { id: morgan.id },
      closedBy: { id: riley.id },
    })
    expect(await done()).toBe(true)

    // One row for the action, and it names both people
    const rows = await auditOf(id, audit)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      actorId: riley.id,
      after: { approvalId, requestedBy: morgan.id },
    })
    if (read) {
      const body = (await (await read()).json()) as {
        timeline: { description?: string }[]
        approval: unknown
      }
      expect(body.approval).toEqual({ needed: false, pending: null })
      expect(
        body.timeline.some(({ description }) =>
          /Asked for by .+, approved by .+\./.test(description ?? '')
        )
      ).toBe(true)
    }

    // A second approval finds it closed, and does nothing
    expect(await problemOf(await approve(riley, approvalId))).toEqual({
      status: 409,
      code: 'STALE_RECORD',
    })
    expect(await problemOf(await approve(riley, approvalId, 2))).toEqual({
      status: 409,
      code: 'APPROVAL_CLOSED',
    })
    expect(await auditOf(id, audit)).toHaveLength(1)
  })

  it('is done at once by one person while the setting is off', async () => {
    from = null
    const { id, answer, done, audit } = await ask()
    expect(answer.status).toBe(200)
    expect(await done()).toBe(true)
    expect(
      await t.db.$count(approvalRequests, eq(approvalRequests.subjectId, id))
    ).toBe(0)
    const [row] = await auditOf(id, audit)
    expect(row.actorId).toBe(morgan.id)
    expect(row.after).not.toHaveProperty('requestedBy')
  })
})

describe('asking', () => {
  it('files a request and leaves the hold open, with no outbox event', async () => {
    const hold = await openTestHold(t)
    const before = await releasesOf(hold.subjectId)
    const response = await release(riley, hold)
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      state: 'open',
      version: hold.version,
      approval: { needed: true, pending: { requestedBy: { id: riley.id } } },
    })
    expect(await holdRow(hold.id)).toEqual(hold)
    expect(await releasesOf(hold.subjectId)).toBe(before)
  })

  it('draws the line at the amount, to the cent', async () => {
    const dollars = (cents: bigint) => formatDecimal(cents, 2)
    const under = await openTestHold(t)
    from = dollars(under.amount + 1n)
    expect((await release(riley, under)).status).toBe(200)
    const at = await openTestHold(t)
    from = dollars(at.amount)
    expect((await release(riley, at)).status).toBe(202)
  })

  it('refuses a second request while one waits, from anyone', async () => {
    const { hold, id } = await askedRelease()
    for (const who of [riley, morgan]) {
      expect(await problemOf(await release(who, hold))).toEqual({
        status: 409,
        code: 'APPROVAL_PENDING',
      })
    }
    expect((await rowOf(id)).state).toBe('pending')
  })

  it('files one request when two people ask at once', async () => {
    const hold = await openTestHold(t)
    const answers = await Promise.all([
      release(riley, hold),
      release(morgan, hold),
    ])
    expect(answers.map(({ status }) => status).sort()).toEqual([202, 409])
  })

  it('answers a repeat with the same key as it did the first time', async () => {
    const hold = await openTestHold(t)
    await verify(riley, 'ops:hold:release')
    const key = crypto.randomUUID()
    const send = () =>
      call('releaseHold', riley, {
        params: { holdId: hold.id },
        body: { expectedVersion: hold.version },
        key,
      })
    expect((await send()).status).toBe(202)
    expect((await send()).status).toBe(202)
    expect(
      await t.db.$count(
        approvalRequests,
        eq(approvalRequests.subjectId, hold.id)
      )
    ).toBe(1)
  })

  it('needs nobody to carry on, to reject, or to take a role away', async () => {
    const parked = await parkedTestDeposit(t)
    expect((await resolve(morgan, parked, 'created')).status).toBe(200)

    const hold = await openTestHold(t)
    const rejected = await call('rejectHold', riley, {
      params: { holdId: hold.id },
      body: { expectedVersion: hold.version, note: 'CUSTOMER_REQUEST' },
    })
    expect(rejected.status).toBe(200)

    const staff = await person(['ops_reviewer', 'auditor'])
    expect((await giveRoles(morgan, staff.id, ['auditor'])).status).toBe(200)
    // Reading everything releases nothing, so an auditor needs nobody
    const plain = await person([])
    expect((await giveRoles(morgan, plain.id, ['auditor'])).status).toBe(200)
  })

  it('does not let an admin make their own second person', async () => {
    const friend = await person([])
    // In small steps: a harmless role first, then the one that acts
    expect((await giveRoles(morgan, friend.id, ['auditor'])).status).toBe(200)
    const asked = await giveRoles(morgan, friend.id, [
      'auditor',
      'ops_reviewer',
    ])
    expect(asked.status).toBe(202)
    expect(await asked.json()).toMatchObject({ roles: ['auditor'] })
    const id = await pendingFor(friend.id)
    const refused = await approve(friend, id)
    expect(refused.status).toBe(403)
    expect(await rolesOf(t.db, friend.id)).toEqual(['auditor'])
  })
})

describe('carrying on where the system stopped to ask', () => {
  const carryOn = async (
    transfer: { id: string; version: number },
    to: string,
    note: string
  ) => {
    await verify(morgan, 'ops:transfer:resolve')
    return call('resolveTransfer', morgan, {
      params: { transferId: transfer.id },
      body: { to, note, expectedVersion: transfer.version },
    })
  }
  const transferRow = async (id: string) =>
    (await t.db.select().from(transfers).where(eq(transfers.id, id)))[0]

  it('keeps a late return settled only once a second person agrees', async () => {
    const customer = await createTestCustomer(t)
    const late = await withTx(t.db, async (tx) => {
      const { transfer } = await createDeposit(tx, {
        customerId: customer.id,
        amount: 600_14n,
        fundingSourceId: 'fs_demo_checking',
        actor: { type: 'system' },
        now: clock,
      })
      const taken = await moveTransfer(tx, transfer, { to: 'submitted' })
      await post(
        tx,
        depositInitiated({
          transferId: transfer.id,
          customerId: customer.id,
          amount: transfer.amount,
        })
      )
      const settled = await settleTransfer(tx, taken, clock)
      return parkTransfer(tx, settled, {
        now: clock,
        reason: 'LATE_RETURN_UNCOVERED',
      })
    })
    // Its return window is over: nothing would look at it again
    clock = new Date(clock.getTime() + 90 * 24 * 3_600_000)

    const asked = await carryOn(late, 'settled', 'CONFIRMED_WITH_BANK')
    expect(asked.status).toBe(202)
    expect(await asked.json()).toMatchObject({
      state: 'parked',
      exits: [
        { to: 'settled', secondPerson: true },
        { to: 'returned', secondPerson: true },
      ],
    })
    const id = await pendingFor(late.id)
    const page = await call('getApproval', riley, {
      params: { approvalId: id },
    })
    expect(await page.json()).toMatchObject({
      title: 'Keep it settled: a parked deposit',
      effect: expect.stringContaining('the platform bears the loss'),
    })
    expect((await approve(riley, id)).status).toBe(200)
    expect((await transferRow(late.id)).state).toBe('settled')
  })

  it('pays a customer the system would not pay only once a second person agrees', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    // The role goes, and the payout stops
    await setRolesOf(customer.userId, [])
    const stopped = await withTx(t.db, async (tx) => {
      const { transfer } = await createWithdrawal(tx, {
        customerId: customer.id,
        amount: 25_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: { type: 'system' },
        now: clock,
      })
      await clearForPayout(tx, transfer, {})
      return (await lockTransfer(tx, transfer.id))!
    })
    expect(stopped.failureReason).toBe('CUSTOMER_NOT_PAYABLE')
    // Another admin gives it back: that alone needs nobody
    await setRolesOf(customer.userId, ['customer'])

    const asked = await carryOn(stopped, 'submitting', 'CUSTOMER_PAYABLE_AGAIN')
    expect(asked.status).toBe(202)
    expect((await transferRow(stopped.id)).state).toBe('parked')
    expect((await approve(riley, await pendingFor(stopped.id))).status).toBe(
      200
    )
    expect((await transferRow(stopped.id)).state).toBe('submitting')
  })

  it('tells the second person when failing could pay twice', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const parked = await withTx(t.db, async (tx) => {
      const { transfer } = await createWithdrawal(tx, {
        customerId: customer.id,
        amount: 25_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: { type: 'system' },
        now: clock,
      })
      await clearForPayout(tx, transfer, {})
      return parkTransfer(tx, (await lockTransfer(tx, transfer.id))!, {
        now: clock,
        reason: 'PROVIDER_RETRIES_EXHAUSTED',
        detail: { providerMayHave: true },
      })
    })
    const asked = await carryOn(parked, 'failed', 'CONFIRMED_WITH_PROVIDER')
    expect(asked.status).toBe(202)
    const page = await call('getApproval', riley, {
      params: { approvalId: await pendingFor(parked.id) },
    })
    expect(((await page.json()) as Approval).warning).toMatch(
      /pays the customer twice/
    )
  })
})

describe('who may approve', () => {
  it('needs a code of its own, used once', async () => {
    const { id } = await askedRelease(morgan)
    const attempt = () =>
      call('approveApproval', riley, {
        params: { approvalId: id },
        body: { expectedVersion: 1 },
      })
    // The code for asking does not approve
    await t.db.delete(stepUpGrants)
    await verify(riley, 'ops:hold:release')
    expect(await problemOf(await attempt())).toEqual({
      status: 403,
      code: 'STEP_UP_REQUIRED',
    })
    await verify(riley, 'ops:approval:decide')
    expect((await attempt()).status).toBe(200)
    expect(
      await t.db.$count(
        stepUpGrants,
        and(
          eq(stepUpGrants.scope, 'ops:approval:decide'),
          sql`${stepUpGrants.consumedAt} is not null`
        )
      )
    ).toBe(1)
  })

  it('still needs a second person with step-up turned off', async () => {
    enforcement = 'off'
    const hold = await openTestHold(t)
    const asked = await call('releaseHold', riley, {
      params: { holdId: hold.id },
      body: { expectedVersion: hold.version },
    })
    expect(asked.status).toBe(202)
    const id = await pendingFor(hold.id)
    expect((await approve(riley, id)).status).toBe(403)
    expect((await approve(morgan, id)).status).toBe(200)
  })

  it('refuses an auditor, and a customer', async () => {
    const { id, hold } = await askedRelease()
    for (const roles of [['auditor'], ['customer'], []] as Role[][]) {
      const who = await person(roles)
      await verify(who, 'ops:approval:decide')
      expect((await approve(who, id)).status).toBe(403)
      expect((await decline(who, id)).status).toBe(403)
    }
    expect((await holdRow(hold.id)).state).toBe('open')
  })

  it('answers 404 to an approver who is the customer', async () => {
    const staff = await person(['customer', 'ops_reviewer'])
    const customer = await createTestCustomer(t, { userId: staff.id })
    const hold = await openTestHold(t, { customerId: customer.id })
    await release(morgan, hold)
    const id = await pendingFor(hold.id)
    expect((await approve(staff, id)).status).toBe(404)
    expect((await decline(staff, id)).status).toBe(404)
    expect(
      (await call('getApproval', staff, { params: { approvalId: id } })).status
    ).toBe(404)
    const listed = await (await call('listApprovals', staff)).text()
    expect(listed).not.toContain(id)
    const everyone = await countPendingApprovals(t.db, riley.id)
    const theirs = await countPendingApprovals(t.db, staff.id)
    expect(theirs.waiting).toBe(everyone.waiting - 1)
    expect((await approve(riley, id)).status).toBe(200)
  })

  it('refuses a person whose own roles would change', async () => {
    const reviewer = await person(['ops_reviewer'])
    await giveRoles(morgan, reviewer.id, ['ops_reviewer', 'ops_admin'])
    const id = await pendingFor(reviewer.id)
    expect(await problemOf(await approve(reviewer, id))).toEqual({
      status: 403,
      code: 'APPROVAL_OWN_ACCOUNT',
    })
    expect(await rolesOf(t.db, reviewer.id)).toEqual(['ops_reviewer'])
  })

  it('a reviewer approves an admin and cannot start a resolve', async () => {
    const parked = await parkedTestDeposit(t)
    await verify(riley, 'ops:transfer:resolve')
    expect((await resolve(riley, parked)).status).toBe(403)
    expect((await resolve(morgan, parked)).status).toBe(202)
    expect((await approve(riley, await pendingFor(parked.id))).status).toBe(200)
  })

  it('says when nobody else could approve', async () => {
    const { id } = await askedRelease(morgan)
    // Everyone else who could, without their role for a moment
    const staff = await t.db
      .delete(userRoles)
      .where(
        and(
          inArray(userRoles.role, ['ops_reviewer', 'ops_admin']),
          ne(userRoles.userId, morgan.id)
        )
      )
      .returning()
    try {
      const alone = await call('getApproval', morgan, {
        params: { approvalId: id },
      })
      expect(await alone.json()).toMatchObject({ someoneCanApprove: false })
    } finally {
      await t.db.insert(userRoles).values(staff)
    }
    const read = async () =>
      (await (
        await call('getApproval', morgan, { params: { approvalId: id } })
      ).json()) as Approval
    expect(await read()).toMatchObject({
      someoneCanApprove: true,
      actions: {
        approve: { allowed: false, reason: 'APPROVAL_OWN_REQUEST' },
        decline: { allowed: true },
      },
    })
  })
})

describe('Postgres', () => {
  const close = (id: string, values: object) =>
    pgError(
      t.db
        .update(approvalRequests)
        .set({ closedAt: clock, ...values })
        .where(eq(approvalRequests.id, id))
    )

  it('refuses an approval by who asked, by whose money it is, and one too late', async () => {
    const { id, hold } = await askedRelease()
    const { aboutUserId } = await rowOf(id)
    for (const closedBy of [riley.id, aboutUserId, null]) {
      expect(await close(id, { state: 'approved', closedBy })).toMatchObject({
        code: '23514',
      })
    }
    expect(
      await close(id, {
        state: 'approved',
        closedBy: morgan.id,
        closedAt: new Date(clock.getTime() + 73 * 3_600_000),
      })
    ).toMatchObject({ constraint: 'approval_requests_in_time_check' })
    expect((await holdRow(hold.id)).state).toBe('open')
  })

  it('keeps what was asked, and a request that ended', async () => {
    const { id } = await askedRelease()
    for (const change of [
      { requestedBy: morgan.id },
      { payload: {} },
      { amount: 1n },
      { expiresAt: new Date(clock.getTime() + 1e10) },
    ]) {
      expect(
        await pgError(
          t.db
            .update(approvalRequests)
            .set(change)
            .where(eq(approvalRequests.id, id))
        )
      ).toMatchObject({ code: '23001' })
    }
    expect((await decline(morgan, id)).status).toBe(200)
    expect(
      await close(id, { state: 'approved', closedBy: morgan.id })
    ).toMatchObject({ code: '23001' })
    expect(
      await pgError(
        t.db.delete(approvalRequests).where(eq(approvalRequests.id, id))
      )
    ).toMatchObject({ code: '23001' })
  })

  it('refuses a request that starts approved or names another user', async () => {
    const { id } = await askedRelease()
    expect((await decline(morgan, id)).status).toBe(200)
    const { action, subjectType, subjectId, subjectVersion, ...rest } =
      await rowOf(id)
    const row = {
      action,
      subjectType,
      subjectId,
      subjectVersion,
      payload: rest.payload,
      aboutUserId: rest.aboutUserId,
      customerId: rest.customerId,
      asset: rest.asset,
      amount: rest.amount,
      requestedBy: rest.requestedBy,
      requestedAt: rest.requestedAt,
      expiresAt: rest.expiresAt,
    }
    const insert = (values: object) =>
      pgError(
        t.db
          .insert(approvalRequests)
          .values({ ...row, state: 'pending', ...values })
      )
    expect(
      await insert({ state: 'approved', closedBy: morgan.id, closedAt: clock })
    ).toMatchObject({ constraint: 'approval_requests_starts_pending' })
    expect(await insert({ aboutUserId: 'someone_else' })).toMatchObject({
      constraint: 'approval_requests_about_user',
    })
  })
})

describe('between asking and approving', () => {
  it('refuses when the transfer moved after the request', async () => {
    const parked = await parkedTestDeposit(t)
    await resolve(morgan, parked)
    const id = await pendingFor(parked.id)
    // Carried on, and parked again: the same state, another moment
    await verify(morgan, 'ops:transfer:resolve')
    await call('resolveTransfer', morgan, {
      params: { transferId: parked.id },
      body: {
        to: 'created',
        note: 'PROVIDER_WORKING_AGAIN',
        expectedVersion: parked.version,
      },
    })
    const again = await withTx(t.db, async (tx) =>
      parkTransfer(tx, (await lockTransfer(tx, parked.id))!, {
        now: clock,
        reason: 'PROVIDER_RETRIES_EXHAUSTED',
      })
    )
    expect(await problemOf(await approve(riley, id))).toEqual({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    // The page offers to ask again, and asking makes room
    const page = await call('getOpsTransfer', riley, {
      params: { transferId: parked.id },
    })
    expect(await page.json()).toMatchObject({
      approval: { needed: true, pending: null },
    })
    expect((await resolve(morgan, again)).status).toBe(202)
    expect(await rowOf(id)).toMatchObject({
      state: 'lapsed',
      lapseReason: 'SUBJECT_CHANGED',
    })
  })

  it('refuses when the roles changed after the request', async () => {
    const user = await person([])
    await giveRoles(morgan, user.id, ['ops_reviewer'])
    const id = await pendingFor(user.id)
    await giveRoles(morgan, user.id, ['auditor'])
    expect(await problemOf(await approve(riley, id))).toEqual({
      status: 409,
      code: 'STALE_RECORD',
    })
    expect(await rolesOf(t.db, user.id)).toEqual(['auditor'])
  })

  it('a role request ends with the change of roles, and does not come back', async () => {
    const user = await person(['auditor'])
    await giveRoles(morgan, user.id, ['auditor', 'ops_reviewer'])
    const id = await pendingFor(user.id)
    // Dismissed, and back as before a day later
    expect((await giveRoles(morgan, user.id, [])).status).toBe(200)
    expect(await rowOf(id)).toMatchObject({
      state: 'lapsed',
      lapseReason: 'SUBJECT_CHANGED',
    })
    expect(await auditOf(id, 'approvals.request.lapsed')).toHaveLength(1)
    expect((await giveRoles(morgan, user.id, ['auditor'])).status).toBe(200)
    expect((await approve(riley, id, 2)).status).toBe(409)
    expect(await rolesOf(t.db, user.id)).toEqual(['auditor'])
  })

  it('refuses when the requester lost the role', async () => {
    const admin = await person(['ops_admin'])
    const parked = await parkedTestDeposit(t)
    await resolve(admin, parked)
    const id = await pendingFor(parked.id)
    // Still staff, and still allowed to approve: not to resolve
    await setRolesOf(admin.id, ['ops_reviewer'])
    expect(await problemOf(await approve(riley, id))).toEqual({
      status: 409,
      code: 'APPROVAL_REQUESTER_NOT_PERMITTED',
    })
    expect((await rowOf(id)).state).toBe('pending')
  })

  it('a hold that was rejected meanwhile stays rejected', async () => {
    const { hold, id } = await askedRelease()
    await call('rejectHold', morgan, {
      params: { holdId: hold.id },
      body: { expectedVersion: hold.version, note: 'CUSTOMER_REQUEST' },
    })
    expect(await problemOf(await approve(morgan, id))).toEqual({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    expect((await holdRow(hold.id)).state).toBe('rejected')
    await approvalSweeper.run(t.db, { now: clock, budgetMs: 5_000 })
    expect(await rowOf(id)).toMatchObject({
      state: 'lapsed',
      lapseReason: 'SUBJECT_CHANGED',
      closedBy: null,
    })
  })

  it('a changed setting decides what comes next, not what waits', async () => {
    const first = await askedRelease()
    // Turned off: one person is enough again, and the request lapses
    from = null
    expect((await release(riley, first.hold)).status).toBe(200)
    expect(await problemOf(await approve(morgan, first.id))).toEqual({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    // A request that waited can still be approved, by somebody else
    from = '0'
    const second = await askedRelease()
    from = null
    expect((await approve(riley, second.id)).status).toBe(403)
    expect((await approve(morgan, second.id)).status).toBe(200)
    expect((await holdRow(second.hold.id)).state).toBe('released')
  })

  it('a failed execution leaves the request pending and the code unspent', async () => {
    const { hold, id } = await askedRelease()
    // The event for the flow is the last thing the release writes
    await t.db.execute(
      sql`create function fail_release() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$`
    )
    await t.db.execute(
      sql`create trigger fail_release before insert on outbox_events for each row execute function fail_release()`
    )
    await t.db.delete(stepUpGrants)
    try {
      expect((await approve(morgan, id)).status).toBe(500)
    } finally {
      await t.db.execute(sql`drop trigger fail_release on outbox_events`)
      await t.db.execute(sql`drop function fail_release`)
    }
    expect((await rowOf(id)).state).toBe('pending')
    expect((await holdRow(hold.id)).state).toBe('open')
    expect(await auditOf(hold.id, 'compliance.hold.released')).toHaveLength(0)
    // The same code still works
    const again = await call('approveApproval', morgan, {
      params: { approvalId: id },
      body: { expectedVersion: 1 },
    })
    expect(again.status).toBe(200)
  })
})

describe('time', () => {
  it('an expired request makes room for a new one', async () => {
    const { hold, id } = await askedRelease()
    const start = clock
    clock = new Date(start.getTime() + 72 * 3_600_000 - 1)
    const page = async () =>
      (await (
        await call('getHold', morgan, { params: { holdId: hold.id } })
      ).json()) as { approval: { pending: { id: string } | null } }
    expect((await page()).approval.pending?.id).toBe(id)
    clock = new Date(start.getTime() + 72 * 3_600_000)
    expect((await page()).approval.pending).toBeNull()
    expect(await problemOf(await approve(morgan, id))).toEqual({
      status: 409,
      code: 'APPROVAL_EXPIRED',
    })
    expect((await release(riley, hold)).status).toBe(202)
    expect(await rowOf(id)).toMatchObject({
      state: 'lapsed',
      lapseReason: 'EXPIRED',
    })
    expect((await approve(morgan, await pendingFor(hold.id))).status).toBe(200)
  })
})

describe('at the same moment', () => {
  const ROUNDS = 5

  it('two approvals at once release once', async () => {
    const other = await person(['ops_reviewer'])
    for (let round = 0; round < ROUNDS; round += 1) {
      const { hold, id } = await askedRelease(riley)
      const before = await releasesOf(hold.subjectId)
      const answers = await Promise.all([
        approve(morgan, id),
        approve(other, id),
      ])
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409])
      expect(await releasesOf(hold.subjectId)).toBe(before + 1)
      expect(await auditOf(hold.id, 'compliance.hold.released')).toHaveLength(1)
    }
  })

  it('one person who presses twice with one key releases once', async () => {
    const { hold, id } = await askedRelease(riley)
    await verify(morgan, 'ops:approval:decide')
    const key = crypto.randomUUID()
    const press = () =>
      call('approveApproval', morgan, {
        params: { approvalId: id },
        body: { expectedVersion: 1 },
        key,
      })
    await Promise.all([press(), press()])
    expect((await press()).status).toBe(200)
    expect(await auditOf(hold.id, 'compliance.hold.released')).toHaveLength(1)
  })

  it('an approval against a decline, a rejection, a release and the sweep', async () => {
    const other = await person(['ops_reviewer'])
    const rivals = [
      ({ id }: { id: string }) => decline(other, id),
      ({ hold }: { hold: { id: string; version: number } }) =>
        call('rejectHold', other, {
          params: { holdId: hold.id },
          body: { expectedVersion: hold.version, note: 'CUSTOMER_REQUEST' },
        }),
      ({ hold }: { hold: { id: string; version: number } }) => {
        from = null
        return release(other, hold)
      },
    ]
    for (const rival of rivals) {
      for (let round = 0; round < ROUNDS; round += 1) {
        from = '0'
        const asked = await askedRelease(riley)
        await verify(morgan, 'ops:approval:decide')
        const [approved, answer] = await Promise.all([
          approve(morgan, asked.id),
          rival(asked),
          approvalSweeper.run(t.db, { now: clock, budgetMs: 5_000 }),
        ])
        // One of the two went through, and never both
        expect([approved.status, answer.status].sort()).toEqual([200, 409])
        const { state } = await holdRow(asked.hold.id)
        const released = await auditOf(
          asked.hold.id,
          'compliance.hold.released'
        )
        expect(released).toHaveLength(state === 'released' ? 1 : 0)
        if (approved.status === 200) {
          expect(state).toBe('released')
          expect((await rowOf(asked.id)).state).toBe('approved')
        }
      }
    }
  })
})

describe('declining', () => {
  it('ends the request and nothing else, and says who', async () => {
    const mine = await askedRelease(riley)
    const withdrawn = await decline(riley, mine.id)
    expect(await withdrawn.json()).toMatchObject({
      state: 'withdrawn',
      closedBy: { id: riley.id },
    })
    const theirs = await askedRelease(riley)
    const declined = await decline(morgan, theirs.id)
    expect(await declined.json()).toMatchObject({ state: 'declined' })
    for (const { hold } of [mine, theirs]) {
      expect(await holdRow(hold.id)).toEqual(hold)
    }
    // And the same thing can be asked for again
    expect((await release(riley, mine.hold)).status).toBe(202)
  })

  it('moves it from one list to the other', async () => {
    const { id } = await askedRelease(riley)
    const ids = async (state: string) => {
      const response = await listApprovals(
        new Request(
          `http://localhost:3000/api/ops/v1/approvals?state=${state}&limit=1`,
          { headers: riley.headers }
        ),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(200)
      const page = (await response.json()) as {
        approvals: { id: string }[]
        nextCursor: string | null
      }
      return page
    }
    clock = new Date(clock.getTime() + 1000)
    expect((await decline(morgan, id)).status).toBe(200)
    const closed = await ids('closed')
    expect(closed.approvals.map((each) => each.id)).toEqual([id])
    expect(closed.nextCursor).not.toBeNull()
  })
})
