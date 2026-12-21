import 'server-only'

import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm'

import type { Db } from '~server/db/client'
import {
  customers,
  kybApplications,
  kybParties,
  kybSendings,
} from '~server/db/schema'
import { serverEnv } from '~server/env'

const DAY_MS = 24 * 60 * 60 * 1000

/** Applications purged in one transaction. */
const BATCH_SIZE = 100

/**
 * Removes the names from business applications that ended without the
 * business ever being verified: every sending is deleted with its
 * company and its people, and a draft that was never sent. The
 * application, its states and its reasons stay, with `purged_at` set.
 * Returns how many applications it purged.
 *
 * - One that was never sent goes as soon as it has expired. Nobody
 *   relied on it.
 * - Any other goes KYB_RETENTION_DAYS after it ended.
 *
 * The records of a verified business are left alone, the rejected
 * applications before it among them. Their time would start when the
 * account closes, and closing one is not built.
 */
export async function purgeBusinessApplications(
  db: Db,
  now: Date,
  retentionDays: number = serverEnv().KYB_RETENTION_DAYS
): Promise<number> {
  let purged = 0
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const due = await tx
        .select({ id: kybApplications.id })
        .from(kybApplications)
        .innerJoin(customers, eq(customers.id, kybApplications.customerId))
        .where(
          and(
            isNull(customers.verifiedAt),
            isNull(kybApplications.purgedAt),
            inArray(kybApplications.state, ['rejected', 'expired']),
            or(
              eq(kybApplications.submissions, 0),
              lte(
                kybApplications.decidedAt,
                new Date(now.getTime() - retentionDays * DAY_MS)
              )
            )
          )
        )
        .limit(BATCH_SIZE)
        .for('update', { of: kybApplications, skipLocked: true })
      const ids = due.map(({ id }) => id)
      if (ids.length === 0) return 0
      await tx.delete(kybParties).where(inArray(kybParties.applicationId, ids))
      await tx
        .delete(kybSendings)
        .where(inArray(kybSendings.applicationId, ids))
      await tx
        .update(kybApplications)
        .set({ purgedAt: now })
        .where(inArray(kybApplications.id, ids))
      return ids.length
    })
    purged += batch
    if (batch < BATCH_SIZE) return purged
  }
}
