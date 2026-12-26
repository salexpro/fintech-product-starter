import 'server-only'

import { purgePasswordLinks } from '~server/auth/better-auth/password-links'
import { purgeExpiredPasskeyChallenges } from '~server/auth/better-auth/passkeys'
import { purgeExpiredGrants } from '~server/auth/step-up-grants'
import { purgeBusinessApplications } from '~server/business/purge'
import type { Db } from '~server/db/client'
import { purgeRateLimitBuckets } from '~server/http/rate-limit'
import { purgeExpired as purgeIdempotencyRecords } from '~server/idempotency/store'
import { purgeTravelRuleNames } from '~server/travel-rule/purge'

/** How many rows a clean-up removed, by table. */
export interface PurgeResult {
  /** Step-up grants that expired more than a day ago. */
  stepUpGrants: number
  /** Rate limit counters whose window has ended. */
  rateLimitBuckets: number
  /** Idempotency records whose key is free again. */
  idempotencyRecords: number
  /** Passkey challenges nobody answered in time. */
  passkeyChallenges: number
  /** Links to a new password, and requests for one, nobody can use now. */
  passwordLinks: number
  /** Business applications whose names were removed. */
  businessApplications: number
  /** Travel Rule records and removed addresses whose names were deleted. */
  travelRuleNames: number
}

/**
 * The daily clean-up: removes rows that have done their job and would
 * otherwise pile up. Each table has its own rule for what is old, kept
 * next to the code that writes it. This only calls them.
 *
 * It also takes the names out of business applications that ended
 * without a verified business, and out of Travel Rule records and
 * removed addresses, once their time is up.
 *
 * It removes nothing that is evidence. The ledger, the audit log and
 * the transitions log are append-only and stay whole.
 *
 * Safe to run at any time and any number of times. It is not held back
 * by the emergency stop: clearing expired rows moves no flow along.
 */
export async function purgeExpiredRows(
  db: Db,
  now: Date
): Promise<PurgeResult> {
  return {
    stepUpGrants: await purgeExpiredGrants(db, now),
    rateLimitBuckets: await purgeRateLimitBuckets(db, now),
    idempotencyRecords: await purgeIdempotencyRecords(db, { now }),
    passkeyChallenges: await purgeExpiredPasskeyChallenges(db, now),
    passwordLinks: await purgePasswordLinks(db, now),
    businessApplications: await purgeBusinessApplications(db, now),
    travelRuleNames: await purgeTravelRuleNames(db, now),
  }
}
