import 'server-only'

import { eq } from 'drizzle-orm'

import { CUSTOMER_AGGREGATE_TYPE } from '~domain/customers/customer'
import type { Executor, Tx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { openCustomerAccount } from '~server/ledger/accounts'
import { recordTransition } from '~server/transitions/record'

export type Customer = typeof customers.$inferSelect

/** The customer record of a user, or null for a user who has none. */
export async function customerOfUser(
  db: Executor,
  userId: string
): Promise<Customer | null> {
  const [row] = await db
    .select()
    .from(customers)
    .where(eq(customers.userId, userId))
  return row ?? null
}

/**
 * Takes a customer's row until the transaction ends. Whoever adds up what
 * the customer moved, or changes what that comes to, takes it first: a
 * deposit or a withdrawal that is asked for, a deposit that settles or comes
 * back, a sale that fills, staff who let a payment go or change a level. So
 * they go one after the other. Read in a statement after this one, and it
 * sees what the one before wrote.
 *
 * **Everybody who takes the row has it alone**, also who only wants to know
 * that it stays as it is (requireCapability, holdStanding). Two that shared it
 * and then both wanted it alone would wait for each other for ever. And
 * Postgres lets everybody who shares a row go before somebody who waits for
 * all of it, so a freeze could wait for as long as they keep coming. They
 * stand in line instead, in the order they came.
 *
 * It is weaker than FOR UPDATE: a row of another table that points at the
 * customer is written meanwhile, and waits for nothing.
 *
 * **The order of locks, everywhere:** the record first (a transfer, an
 * order, a hold), then its customer, then a request for approval or the
 * address of a send, and the ledger last (docs/ledger.md#the-order-of-locks).
 */
export async function lockCustomerMoney(
  tx: Tx,
  customerId: string
): Promise<void> {
  await tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.id, customerId))
    .for('no key update')
}

/**
 * Opens the customer record of a user and its ledger account, or
 * returns the record that is already there. Safe to call again, and
 * from two transactions at once: the unique index on `user_id` lets one
 * of them insert, and the other waits for it and then reads its row.
 *
 * A new customer starts `active` and not verified, so it can look
 * around and cannot move money until the identity checks pass. The
 * customer that is made here gets its first row in the transitions
 * log, from no state to `active`, made by the system. A call that
 * finds the customer there writes none.
 *
 * It takes a transaction so that the record and the account exist
 * together or not at all.
 */
export async function openCustomer(tx: Tx, userId: string): Promise<Customer> {
  if (!userId) throw new RangeError('A customer needs a user id')

  const [inserted] = await tx
    .insert(customers)
    // To the millisecond, as the cursor of the ops console's list keeps it
    .values({ userId, createdAt: getRouteRuntime().now() })
    .onConflictDoNothing({ target: customers.userId })
    .returning()
  if (inserted) {
    await recordTransition(tx, {
      aggregateType: CUSTOMER_AGGREGATE_TYPE,
      aggregateId: inserted.id,
      from: null,
      to: inserted.status,
      actor: { type: 'system' },
    })
  }
  const customer = inserted ?? (await customerOfUser(tx, userId))
  if (!customer) {
    // The insert found a row and the read did not. Customers are never
    // deleted, so this cannot happen under read committed.
    throw new Error('The customer record could not be read back')
  }

  // Also for an existing customer: the account is opened if it is
  // missing, and left alone if it is there
  await openCustomerAccount(tx, customer.id)
  return customer
}
