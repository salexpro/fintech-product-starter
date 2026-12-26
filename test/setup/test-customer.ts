import { eq } from 'drizzle-orm'

import type { CustomerStatus } from '~domain/customers/customer'
import {
  buyFilled,
  buyLocked,
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  tradeSettled,
} from '~domain/ledger/templates'
import { openCustomer, type Customer } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { authUser, customers, userRoles } from '~server/db/schema'

import type { TestDb } from './test-db'
import { postJournals as post } from './test-ledger'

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
    // A user with a name, as anyone who signed up has. A send to an
    // address needs one for its Travel Rule record
    await tx
      .insert(authUser)
      .values({
        id: userId,
        name: 'Tessa Vale',
        email: `${userId}@example.org`,
        emailVerified: true,
      })
      .onConflictDoNothing()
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
 * Returns the reference of the two journals.
 */
export async function fundTestCustomer(
  t: TestDb,
  customerId: string,
  cents: bigint
): Promise<string> {
  const transferId = crypto.randomUUID()
  const deposit = { transferId, customerId, amount: cents }
  await withTx(t.db, (tx) =>
    post(tx, depositInitiated(deposit), depositSettled(deposit))
  )
  return transferId
}

/**
 * Gives a customer ACUSD they can send, through the journals of a
 * deposit and a conversion, so the supply on the ledger matches what
 * the custodian holds. `cents` is the dollars turned into it.
 */
export async function fundTestAcusd(
  t: TestDb,
  customerId: string,
  cents: bigint
): Promise<void> {
  const reference = crypto.randomUUID()
  const deposit = { transferId: reference, customerId, amount: cents }
  const mint = { conversionId: reference, customerId, usdAmount: cents }
  await withTx(t.db, (tx) =>
    post(
      tx,
      depositInitiated(deposit),
      depositSettled(deposit),
      mintLocked(mint),
      ...mintAccepted(mint),
      mintConfirmed(mint)
    )
  )
}

/** Gives a customer NOVA shares, in share units, bought for 1,000 dollars. */
export async function fundTestShares(
  t: TestDb,
  customerId: string,
  quantity: bigint
): Promise<void> {
  const cents = 1_000_00n
  await fundTestCustomer(t, customerId, cents)
  await buyTestShares(t, customerId, { cents, quantity })
}

/**
 * Turns dollars a customer has into NOVA shares, one unless told otherwise.
 * It is how a deposit that just arrived can be spent: it cannot leave yet
 * (docs/limits.md).
 */
export async function buyTestShares(
  t: TestDb,
  customerId: string,
  { cents: amount, quantity = 1_000000n }: { cents: bigint; quantity?: bigint }
): Promise<void> {
  const fillId = crypto.randomUUID()
  await withTx(t.db, (tx) =>
    post(
      tx,
      buyLocked({ orderId: fillId, customerId, amount }),
      buyFilled({ fillId, customerId, symbol: 'NOVA', quantity, amount }),
      tradeSettled({ fillId, side: 'buy', amount })
    )
  )
}
