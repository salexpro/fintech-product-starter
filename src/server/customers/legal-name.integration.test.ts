import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  onboardingHarness,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { legalNameOf } from './legal-name'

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
