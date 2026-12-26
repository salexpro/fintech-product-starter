import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { idempotencyRecords, travelRuleParties } from '~server/db/schema'
import { countTravelRuleReviews } from '~server/travel-rule/ops'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { reviewedTestSend } from '~test/setup/test-transfer'
import {
  onboardingHarness,
  problemOf,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

// The routes staff use for Travel Rule records: the queue, one record
// with or without its names, and the decisions. What a decision does to
// the send is in src/server/travel-rule.

let t: TestDb
let h: OnboardingHarness
let riley: Caller
let avery: Caller

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  h = onboardingHarness(t)
  const user = h.memory.addUser({ totpCode: '123456' })
  await withTx(t.db, (tx) =>
    setRoles(tx, {
      userId: user.id,
      roles: ['ops_reviewer'],
      grantedBy: 'test',
    })
  )
  riley = { userId: user.id, headers: h.memory.signIn(user.id).headers }
  avery = await h.person(['auditor'])
})
afterAll(async () => {
  h.close()
  await t.close()
})

interface Listed {
  records: { transferId: string; customerName: string | null }[]
  nextCursor: string | null
}
const listOf = async (caller: Caller, query?: Record<string, string>) => {
  const response = await h.call('listTravelRule', caller, { query })
  expect(response.status).toBe(200)
  return (await response.json()) as Listed
}
const read = (caller: Caller, transferId: string) =>
  h.call('getTravelRule', caller, { params: { transferId } })

/** A send in review by a customer whose name the test knows. */
async function namedSend() {
  const customer = await h.customer()
  h.advance(60)
  const { id } = await reviewedTestSend(t, {
    customerId: customer.customer.id,
    now: h.now(),
  })
  return { id, customer, name: `User ${customer.userId}` }
}

describe('the queue', () => {
  it('lists what waits, the longest waiting first, a page at a time', async () => {
    const sends = [await namedSend(), await namedSend(), await namedSend()]
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: Listed = await listOf(riley, {
        limit: '2',
        ...(cursor ? { cursor } : {}),
      })
      seen.push(...page.records.map((record) => record.transferId))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(sends.map(({ id }) => id))
    // Every record comes newest first
    const all = await listOf(riley, { state: 'all' })
    expect(all.records.map((record) => record.transferId)).toEqual(
      [...seen].reverse()
    )
    expect((await listOf(riley, { state: 'sent' })).records).toEqual([])

    const wrong = await h.call('listTravelRule', riley, {
      query: { cursor: 'nonsense' },
    })
    expect(wrong.status).toBe(422)
  })
})

describe('the names', () => {
  it('are in the list for who may decide, and for nobody else', async () => {
    const { id, name } = await namedSend()
    const nameIn = async (caller: Caller) =>
      (await listOf(caller)).records.find((record) => record.transferId === id)
        ?.customerName
    expect(await nameIn(riley)).toBe(name)
    expect(await nameIn(avery)).toBeNull()
    expect(JSON.stringify(await listOf(avery))).not.toContain('User ')
  })

  it('are read by who may decide, and by nobody else', async () => {
    const { id, name } = await namedSend()
    const seen = await (await read(riley, id)).json()
    expect(seen.names).toEqual({
      status: 'shown',
      originator: name,
      recipient: name,
    })
    const audited = await (await read(avery, id)).json()
    expect(audited.names).toEqual({ status: 'not_permitted' })
    expect(JSON.stringify(audited)).not.toContain(name)
    expect(audited.actions.approve).toMatchObject({
      reason: 'TRAVEL_RULE_DECIDE_NOT_PERMITTED',
    })

    await t.db
      .delete(travelRuleParties)
      .where(eq(travelRuleParties.transferId, id))
    expect((await (await read(riley, id)).json()).names).toEqual({
      status: 'deleted',
    })
  })

  it('are left out of the answer to a write, and out of what is kept of it', async () => {
    const { id, name } = await namedSend()
    const rejected = await h.call('rejectTravelRule', riley, {
      params: { transferId: id },
      body: { note: 'CUSTOMER_REQUEST', expectedVersion: 2 },
    })
    expect(rejected.status).toBe(200)
    const text = await rejected.text()
    expect(text).toContain('left_out')
    expect(text).not.toContain(name)
    const kept = JSON.stringify(await t.db.select().from(idempotencyRecords))
    expect(kept).toContain('left_out')
    expect(kept).not.toContain(name)
  })
})

describe('an approval', () => {
  it('asks for a fresh code of its own scope first', async () => {
    const { id } = await namedSend()
    const request = {
      params: { transferId: id },
      body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 2 },
    }
    const approve = () => h.call('approveTravelRule', riley, request)
    const challenged = await approve()
    expect(challenged.status).toBe(403)
    expect(await problemOf(challenged)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:travel-rule:approve',
    })
    const verified = await h.call('verifyStepUp', riley, {
      body: {
        scope: 'ops:travel-rule:approve',
        request,
        method: 'totp',
        code: '123456',
      },
    })
    expect(verified.status).toBe(200)
    const approved = await approve()
    expect(approved.status).toBe(200)
    expect(await approved.json()).toMatchObject({
      state: 'satisfied',
      transferState: 'submitting',
      decision: { by: { id: riley.userId } },
    })
  })
})

describe('a member of staff who is the customer', () => {
  it('does not find their own record anywhere, and cannot decide it', async () => {
    const { id, customer } = await namedSend()
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: customer.userId,
        roles: ['customer', 'ops_reviewer'],
        grantedBy: 'test',
      })
    )
    const list = await listOf(customer, { state: 'all' })
    expect(list.records.map((record) => record.transferId)).not.toContain(id)
    expect((await read(customer, id)).status).toBe(404)
    // Also with an old copy: nothing says the record is there
    for (const expectedVersion of [1, 2]) {
      const refused = await h.call('rejectTravelRule', customer, {
        params: { transferId: id },
        body: { note: 'CUSTOMER_REQUEST', expectedVersion },
      })
      expect(refused.status).toBe(404)
    }
    const everyone = await countTravelRuleReviews(t.db, riley.userId)
    const theirs = await countTravelRuleReviews(t.db, customer.userId)
    expect(theirs.waiting).toBe(everyone.waiting - 1)
  })
})
