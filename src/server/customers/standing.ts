import 'server-only'

import { eq, sql, type SQL } from 'drizzle-orm'

import type { CustomerStatus } from '~domain/customers/customer'
import { wasFrozenSince } from '~domain/customers/freeze'
import type { Executor, Tx } from '~server/db/client'
import { customers } from '~server/db/schema'

/**
 * Whether what a customer asked for may still go out.
 *
 * Asking is easy and the moment is not. Between "the account is active"
 * and the call to the bank, somebody can freeze the account, and the money
 * leaves after they were told that it cannot. So the question comes with a
 * lock:
 *
 * - Whoever hands something to a provider takes the customer's row, and
 *   makes the call in the same transaction.
 * - A freeze takes the same row.
 *
 * One of the two is first. Either the call is over before the freeze
 * commits, or the call is never made. Nobody shares the row
 * (lockCustomerMoney), so they stand in line: a freeze waits for the call
 * that is under way and for those that were in line before it, each of them
 * no longer than its deadline, and nothing that comes later goes before it.
 * The price is that the calls for one customer go one at a time.
 *
 * Lock order, everywhere: the record first (a transfer, an order, a
 * conversion), then its customer, then the address of a send. A freeze takes
 * the customer and none of the others, so nobody waits in a circle.
 */

type Standing = Pick<typeof customers.$inferSelect, 'status' | 'freezes'>

const WORDS: Record<Exclude<CustomerStatus, 'active'>, string> = {
  restricted: 'the account is frozen',
  closed: 'the account is closed',
}

const whyNot = ({ status }: Standing): string | null =>
  status === 'active' ? null : WORDS[status]

async function standingOf(
  read: Promise<Standing[]>,
  customerId: string
): Promise<Standing> {
  const [standing] = await read
  if (!standing) {
    // A foreign key keeps the customer of every record
    throw new Error(`There is no customer ${customerId}`)
  }
  return standing
}

const COLUMNS = { status: customers.status, freezes: customers.freezes }

/** Why nothing goes out for a customer now, or null. For a screen: it takes no lock. */
export async function whyNothingGoesOut(
  db: Executor,
  customerId: string
): Promise<string | null> {
  return whyNot(
    await standingOf(
      db.select(COLUMNS).from(customers).where(eq(customers.id, customerId)),
      customerId
    )
  )
}

/**
 * Holds the customer's standing as it is until the transaction ends, and
 * answers with it. A freeze that comes meanwhile waits, and so does the next
 * hand-over of this customer. FOR SHARE would let that one, and all that
 * follow, go before the freeze.
 */
export function holdStanding(tx: Tx, customerId: string): Promise<Standing> {
  return standingOf(
    tx
      .select(COLUMNS)
      .from(customers)
      .where(eq(customers.id, customerId))
      .for('no key update'),
    customerId
  )
}

/**
 * The freezes of a customer at this moment, for the row of something they
 * ask for. A route holds the customer's row by then (requireCapability), so
 * a freeze has either counted already or comes after the row is in.
 */
export const freezesOf = (customerId: string): SQL<number> =>
  sql<number>`(select ${customers.freezes} from ${customers} where ${customers.id} = ${customerId})`

/** Something a customer asked for, as every table of them keeps it. */
export interface AskedFor {
  customerId: string
  /** The freezes of the customer when it was asked for. */
  customerFreezes: number
}

/**
 * Why something does not go out, or null when it may. Ask it right before
 * the call to the provider, in the transaction that makes the call, with
 * the record locked.
 *
 * It also stops what was on its way when the account was frozen, after the
 * account goes on. Whoever was in there may have asked for it, and letting
 * an account go on decides about the account, not about its payments. A
 * person who sends a parked payment on has decided, and it keeps the count
 * of that moment.
 */
export async function whyItStops(
  tx: Tx,
  asked: AskedFor
): Promise<string | null> {
  const standing = await holdStanding(tx, asked.customerId)
  return (
    whyNot(standing) ??
    (wasFrozenSince(asked, standing)
      ? 'the account was frozen after the customer asked for this'
      : null)
  )
}
