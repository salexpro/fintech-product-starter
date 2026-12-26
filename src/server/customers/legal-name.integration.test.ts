import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { businessSteps, detailsWith } from '~test/support/business'
import {
  onboardingHarness,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { businessesNamed, legalNameOf } from './legal-name'
import { searchOpsCustomers } from './ops-read'

let t: TestDb
let h: OnboardingHarness

beforeAll(async () => {
  t = await createTestDb()
  h = onboardingHarness(t)
})
afterAll(async () => {
  h.close()
  await t.close()
})

describe('legalNameOf', () => {
  it('is the sign-in name of a person', async () => {
    const { customer } = await h.customer()
    const user = h.memory.adapter.users
    const [signedIn] = await user.findMany(t.db, [customer.userId])
    expect(await legalNameOf(t.db, customer)).toBe(signedIn.name)
  })

  it('is null for a user the sign-in provider does not know', async () => {
    expect(
      await legalNameOf(t.db, {
        id: crypto.randomUUID(),
        kind: 'person',
        userId: 'nobody',
      })
    ).toBeNull()
  })
})

describe('the kind of a customer', () => {
  it('starts as a person, and cannot change once there is an identity application', async () => {
    const caller = await h.customer()
    expect(caller.customer.kind).toBe('person')
    await h.submit(caller)
    const error = await pgError(
      withTx(t.db, (tx) =>
        tx
          .update(customers)
          .set({ kind: 'business' })
          .where(sql`${customers.id} = ${caller.customer.id}`)
      )
    )
    expect(error).toMatchObject({
      code: '23503',
      constraint: 'kyc_applications_customer_kind_fk',
    })
  })
})

describe('finding a business by its name', () => {
  it('takes the start of each part of the name it was approved under', async () => {
    const steps = businessSteps(t, h)
    const [owner, waiting, riley] = [
      await h.customer(),
      await h.customer(),
      await h.person(['ops_reviewer']),
    ]
    const { id } = await steps.toReview(owner, detailsWith('otto_lind'))
    const decided = await steps.decide(riley, id, {
      decision: 'approve',
      reason: 'RISK_ACCEPTED',
    })
    expect(decided.status, await decided.clone().text()).toBe(200)
    // The same business, and nobody has approved it
    await steps.toReview(waiting, detailsWith('otto_lind'))

    // It became a business with its first draft
    const business = { ...owner.customer, kind: 'business' } as const
    const name = (await legalNameOf(t.db, business))!
    const [first, second] = name.split(' ')
    const start = (word: string) => word.slice(0, 3).toUpperCase()
    for (const words of [
      [start(first)],
      [start(second)],
      [start(second), start(first)],
    ]) {
      expect(await businessesNamed(t.db, words, 10), words.join()).toEqual([
        owner.customer.id,
      ])
    }
    expect(await businessesNamed(t.db, [first.slice(1, 5)], 10)).toEqual([])

    const { customers: found } = await searchOpsCustomers(t.db, {
      search: { by: 'name', words: [start(first)] },
      limit: 25,
      viewerId: riley.userId,
      auth: h.memory.adapter,
    })
    // By the name of the business, and not of the person who signs in
    expect(found).toMatchObject([
      { id: owner.customer.id, kind: 'business', name },
    ])
  })
})
