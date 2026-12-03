import { and, count, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { customers, transfers } from '~server/db/schema'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { notOwnedBy } from './own-records'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

/**
 * Rows of one customer with no transfer: the join gives each a null
 * transfer customer id, as a record with no customer would have.
 */
const rowsKept = async (customerId: string, viewerId: string) => {
  const [row] = await t.db
    .select({ kept: count() })
    .from(customers)
    .leftJoin(transfers, eq(transfers.id, customers.id))
    .where(
      and(
        eq(customers.id, customerId),
        notOwnedBy(viewerId, transfers.customerId)
      )
    )
  return row.kept
}

describe('notOwnedBy', () => {
  it('keeps a row with no customer id, for a viewer who is a customer or not', async () => {
    const customer = await createTestCustomer(t)
    // Someone who is not a customer, and a customer
    expect(await rowsKept(customer.id, 'nobody_staff')).toBe(1)
    expect(await rowsKept(customer.id, customer.userId)).toBe(1)
  })

  it("leaves out only the viewer's own records", async () => {
    const owner = await createTestCustomer(t)
    const other = await createTestCustomer(t)
    const of = async (viewerId: string) =>
      (
        await t.db
          .select({ id: customers.id })
          .from(customers)
          .where(
            and(eq(customers.id, owner.id), notOwnedBy(viewerId, customers.id))
          )
      ).length
    expect(await of(owner.userId)).toBe(0)
    expect(await of(other.userId)).toBe(1)
    expect(await of('nobody_staff')).toBe(1)
  })
})
