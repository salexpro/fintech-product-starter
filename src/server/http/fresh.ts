import 'server-only'

import { API_ERROR_CODES } from '~lib/api/problem'

import { ApiProblem } from './problem'

/** What a person is told when the record changed under them. */
export const STALE_RECORD_DETAIL =
  'This changed since you loaded it. Reload and try again.'

/**
 * Refuses a write that was decided on an older state of a record.
 *
 * A person looks at a record, thinks, and acts. In between, someone
 * else or a background step may have changed it. The request carries
 * the `version` the person saw as `expectedVersion`, and the handler
 * compares it with the row it has just locked:
 *
 *   const [hold] = await tx.select().from(holds)
 *     .where(eq(holds.id, params.holdId)).for('update')
 *   assertFresh(hold.version, body.expectedVersion)
 *
 * When they differ it answers 409 STALE_RECORD, and nothing is
 * changed. The interface reloads the record and lets the person look
 * again. Lock the row first, as above, or two requests with the same
 * version could both pass.
 *
 * This is not for a refusal the record itself gives. "This hold was
 * already released" is a business answer with a code of its own, and
 * reloading does not make it go away.
 */
export function assertFresh(
  actualVersion: number,
  expectedVersion: number
): void {
  if (actualVersion !== expectedVersion) throw staleRecord()
}

/** The refusal itself, for a record that is known by more than a version. */
export const staleRecord = () =>
  new ApiProblem({
    status: 409,
    code: API_ERROR_CODES.stale_record,
    detail: STALE_RECORD_DETAIL,
  })
