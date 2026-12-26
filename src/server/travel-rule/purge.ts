import 'server-only'

import { and, inArray, isNotNull, lte } from 'drizzle-orm'

import type { Db } from '~server/db/client'
import { travelRuleParties, withdrawalDestinations } from '~server/db/schema'
import { serverEnv } from '~server/env'

const DAY_MS = 24 * 60 * 60 * 1000

/** Rows changed in one statement. */
const BATCH_SIZE = 500

/** Runs a batch again until one comes back short. */
async function inBatches(batch: () => Promise<unknown[]>): Promise<number> {
  for (let total = 0; ;) {
    const { length } = await batch()
    total += length
    if (length < BATCH_SIZE) return total
  }
}

/**
 * Deletes the names the Travel Rule asked for, once their time is up:
 *
 * - the names in a record, on the day set when its send ended. The
 *   record stays, with its states and its reasons;
 * - the name on an address, TRAVEL_RULE_RETENTION_DAYS after the
 *   customer removed it. The address stays.
 *
 * The names of a send that is still under way, and of an address still
 * on a list, are never touched. Returns how many rows lost a name.
 */
export async function purgeTravelRuleNames(db: Db, now: Date): Promise<number> {
  const parties = await inBatches(() =>
    db
      .delete(travelRuleParties)
      .where(
        inArray(
          travelRuleParties.transferId,
          db
            .select({ id: travelRuleParties.transferId })
            .from(travelRuleParties)
            .where(lte(travelRuleParties.deleteAfter, now))
            .limit(BATCH_SIZE)
        )
      )
      .returning({ id: travelRuleParties.transferId })
  )
  const removedBefore = new Date(
    now.getTime() - serverEnv().TRAVEL_RULE_RETENTION_DAYS * DAY_MS
  )
  const addresses = await inBatches(() =>
    db
      .update(withdrawalDestinations)
      .set({ recipientName: null })
      .where(
        inArray(
          withdrawalDestinations.id,
          db
            .select({ id: withdrawalDestinations.id })
            .from(withdrawalDestinations)
            .where(
              and(
                isNotNull(withdrawalDestinations.recipientName),
                lte(withdrawalDestinations.removedAt, removedBefore)
              )
            )
            .limit(BATCH_SIZE)
        )
      )
      .returning({ id: withdrawalDestinations.id })
  )
  return parties + addresses
}
