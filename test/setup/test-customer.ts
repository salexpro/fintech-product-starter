import { eq } from 'drizzle-orm'

import type { CustomerStatus } from '~domain/customers/customer'
import { depositInitiated, depositSettled } from '~domain/ledger/templates'
import { openCustomer, type Customer } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { customers, userRoles } from '~server/db/schema'
import { post } from '~server/ledger/post'

import type { TestDb } from './test-db'

export interface TestCustomerOptions {
  /** The user the customer belongs to. A new id by default. */
  userId?: string
  /**
   * Whether the identity checks have passed. True by default: most
   * tests are about a customer who can move money.
   */
  verified?: boolean
  /** `active` by default. */
  status?: CustomerStatus
  /**
   * Whether the user holds the `customer` role. True by default, as a
   * real customer does. False makes a user with a record and no role,
   * whose access ops took away.
   */
  role?: boolean
}

let count = 0

/**
 * A customer record with its ledger account, in the state a test
 * needs. For a user who already has one, such as someone given the
 * customer role, it puts that record in the given state.
 *
 * It writes `verified_at` and `status` straight to the row, so a test
 * can start from any state. In the app they change through
 * verifyCustomer and setCustomerStatus, which also write audit rows.
 */
export async function createTestCustomer(
  t: TestDb,
  options: TestCustomerOptions = {}
): Promise<Customer> {
  count += 1
  const userId = options.userId ?? `test_customer_${count}_${Date.now()}`
  const opened = await withTx(t.db, async (tx) => {
    // A customer holds the customer role, as one made through setRoles
    // does. role: false makes a record without it.
    if (options.role ?? true) {
      await tx
        .insert(userRoles)
        .values({ userId, role: 'customer', grantedBy: 'test' })
        .onConflictDoNothing()
    }
    return openCustomer(tx, userId)
  })
  const [customer] = await t.db
    .update(customers)
    .set({
      status: options.status ?? 'active',
      verifiedAt: (options.verified ?? true) ? new Date() : null,
    })
    .where(eq(customers.id, opened.id))
    .returning()
  return customer
}

/**
 * Gives a customer dollars they can spend, in cents, the way a deposit
 * does: through the posting templates, so the ledger stays balanced.
 */
export async function fundTestCustomer(
  t: TestDb,
  customerId: string,
  cents: bigint
): Promise<void> {
  count += 1
  const deposit = {
    transferId: `test_funding_${count}_${customerId}`,
    customerId,
    amount: cents,
  }
  await withTx(t.db, async (tx) => {
    await post(tx, depositInitiated(deposit))
    await post(tx, depositSettled(deposit))
  })
}
