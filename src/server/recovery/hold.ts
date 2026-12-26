import 'server-only'

import { and, desc, eq, gt, type SQL } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { accountRecoveries, customers } from '~server/db/schema'

/** The end of the last hold that is still on, of the recoveries `whose` finds. */
const lastHold = (now: Date, whose: SQL | undefined) =>
  and(whose, gt(accountRecoveries.holdsUntil, now))

/**
 * Until when nothing leaves the account of a customer, or null when a
 * payment may go. Read it with the customer's row locked, before money goes
 * out: a recovery takes the same row first (lockPerson in record.ts).
 */
export async function recoveryHoldOf(
  db: Executor,
  customerId: string,
  now: Date
): Promise<Date | null> {
  const [last] = await db
    .select({ holdsUntil: accountRecoveries.holdsUntil })
    .from(accountRecoveries)
    .innerJoin(customers, eq(customers.userId, accountRecoveries.userId))
    .where(lastHold(now, eq(customers.id, customerId)))
    .orderBy(desc(accountRecoveries.holdsUntil))
    .limit(1)
  return last?.holdsUntil ?? null
}

/** The same for whoever signs in, customer or staff. */
export async function recoveryHoldOfUser(
  db: Executor,
  userId: string,
  now: Date
): Promise<Date | null> {
  const [last] = await db
    .select({ holdsUntil: accountRecoveries.holdsUntil })
    .from(accountRecoveries)
    .where(lastHold(now, eq(accountRecoveries.userId, userId)))
    .orderBy(desc(accountRecoveries.holdsUntil))
    .limit(1)
  return last?.holdsUntil ?? null
}
