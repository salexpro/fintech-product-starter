import 'server-only'

import { eq } from 'drizzle-orm'

import type { Executor, Tx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { openCustomerAccount } from '~server/ledger/accounts'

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
 * Opens the customer record of a user and its ledger account, or
 * returns the record that is already there. Safe to call again, and
 * from two transactions at once: the unique index on `user_id` lets one
 * of them insert, and the other waits for it and then reads its row.
 *
 * A new customer starts `active` and not verified, so it can look
 * around and cannot move money until the identity checks pass.
 *
 * It takes a transaction so that the record and the account exist
 * together or not at all.
 */
export async function openCustomer(tx: Tx, userId: string): Promise<Customer> {
  if (!userId) throw new RangeError('A customer needs a user id')

  const [inserted] = await tx
    .insert(customers)
    .values({ userId })
    .onConflictDoNothing({ target: customers.userId })
    .returning()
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
