import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import {
  approvalRequests,
  conversions,
  customers,
  kybApplications,
  kybSendings,
  orders,
  screeningHolds,
  transfers,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { GET as listApprovals } from './approvals/route'
import { GET as listConversions } from './conversions/route'
import { GET as listHolds } from './holds/route'
import { GET as listOrders } from './orders/route'
import { GET as listTransfers } from './transfers/route'

// Whose record each row of a list is. A name is personal data: a list
// shows it to the roles that can open the record, whose page names the
// customer, and never has a row about the person who reads it.

const ORIGIN = 'http://localhost:3000'
const clock = new Date('2026-03-02T09:00:00.000Z')

let t: TestDb
let memory: MemoryAuth

async function person(name: string, roles: Role[]) {
  const user = memory.addUser({ name })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
  )
  return {
    userId: user.id,
    customer: await customerOfUser(t.db, user.id),
    headers: memory.signIn(user.id).headers,
  }
}

/** One record of each kind for this customer. */
async function records(customerId: string, userId: string) {
  await t.db.insert(transfers).values({
    customerId,
    kind: 'deposit',
    rail: 'bank',
    asset: 'USD',
    amount: 25_00n,
    state: 'pending',
    fundingSourceId: 'fs_test',
  })
  await t.db.insert(orders).values({
    customerId,
    symbol: 'ACME',
    side: 'sell',
    type: 'market',
    quantity: 1n,
    quotePrice: 100n,
    worstPrice: 95n,
    state: 'submitted',
    createdAt: clock,
  })
  await t.db.insert(conversions).values({
    customerId,
    direction: 'mint',
    usdAmount: 50_00n,
    state: 'locked',
  })
  await t.db.insert(screeningHolds).values({
    subjectType: 'transfer',
    subjectId: crypto.randomUUID(),
    customerId,
    reason: 'SCREENING_AMOUNT_LIMIT',
    direction: 'out',
    asset: 'USD',
    amount: 25_00n,
  })
  await t.db.insert(approvalRequests).values({
    action: 'hold.release',
    subjectType: 'screening_hold',
    subjectId: crypto.randomUUID(),
    subjectVersion: 1,
    payload: { direction: 'out' },
    aboutUserId: userId,
    customerId,
    asset: 'USD',
    amount: 25_00n,
    requestedBy: 'someone',
    requestedAt: clock,
    expiresAt: new Date(+clock + 60 * 60 * 1000),
  })
}

const LISTS = {
  transfers: [listTransfers, 'transfers', 'customerName'],
  orders: [listOrders, 'orders', 'customerName'],
  conversions: [listConversions, 'conversions', 'customerName'],
  holds: [listHolds, 'holds', 'customerName'],
  approvals: [listApprovals, 'approvals', 'aboutName'],
} as const

async function namesIn(list: keyof typeof LISTS, headers: Headers) {
  const [route, rows, field] = LISTS[list]
  const response = await route(
    new Request(`${ORIGIN}/api/ops/v1/${list}`, { headers }),
    { params: Promise.resolve({}) } satisfies RouteContext
  )
  expect(response.status).toBe(200)
  const body = (await response.json()) as Record<
    string,
    Record<string, string | null>[]
  >
  return body[rows].map((row) => row[field]).sort()
}

let staffCustomer: Awaited<ReturnType<typeof person>>

beforeAll(async () => {
  t = await createTestDb()
  memory = createMemoryAuth()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  const jordan = await person('Jordan Lee', ['customer'])
  await records(jordan.customer!.id, jordan.userId)

  // A business goes by the legal name that was approved last
  const marta = await person('Marta Sol', ['customer'])
  const businessId = marta.customer!.id
  await t.db
    .update(customers)
    .set({ kind: 'business' })
    .where(eq(customers.id, businessId))
  for (const [legalName, state, minutes] of [
    ['Old Bakery Lda', 'approved', 0],
    ['Example Bakery Lda', 'approved', 1],
    ['Not This One Lda', 'rejected', 2],
  ] as const) {
    const [application] = await t.db
      .insert(kybApplications)
      .values({
        customerId: businessId,
        state,
        submissions: 1,
        createdAt: new Date(+clock + minutes * 60_000),
      })
      .returning()
    await t.db.insert(kybSendings).values({
      applicationId: application.id,
      submission: 1,
      legalName,
      legalForm: 'private_limited',
      registrationNumber: 'TEST-1',
      country: 'PT',
      registeredAddress: '1 Example Street',
      activity: 'food_and_drink',
    })
  }
  await records(businessId, marta.userId)

  staffCustomer = await person('Robin Vale', ['customer', 'ops_admin'])
  await records(staffCustomer.customer!.id, staffCustomer.userId)
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

describe.each(Object.keys(LISTS) as (keyof typeof LISTS)[])(
  'the list of %s',
  (list) => {
    it.each<Role>(['ops_reviewer', 'ops_admin', 'auditor'])(
      'says to %s whose record each row is',
      async (role) => {
        const reader = await person('Riley Chen', [role])
        expect(await namesIn(list, reader.headers)).toEqual([
          'Example Bakery Lda',
          'Jordan Lee',
          'Robin Vale',
        ])
      }
    )

    it('has no row about the person who reads it', async () => {
      expect(await namesIn(list, staffCustomer.headers)).toEqual([
        'Example Bakery Lda',
        'Jordan Lee',
      ])
    })
  }
)

// The last one: a request can never be taken out of the table again
describe('a request to change roles', () => {
  it('names the user whose roles would change', async () => {
    const about = memory.addUser({ name: 'Sam Rivera' })
    await t.db.insert(approvalRequests).values({
      action: 'role.grant',
      subjectType: 'user',
      subjectId: about.id,
      payload: { before: ['customer'], after: ['customer', 'auditor'] },
      aboutUserId: about.id,
      requestedBy: 'someone',
      requestedAt: clock,
      expiresAt: new Date(+clock + 60 * 60 * 1000),
    })
    const reader = await person('Riley Chen', ['ops_reviewer'])
    expect(await namesIn('approvals', reader.headers)).toContain('Sam Rivera')
  })
})
