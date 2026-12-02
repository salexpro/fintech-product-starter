import 'server-only'

import { and, asc, eq, gt, lte, or, sql, type SQL } from 'drizzle-orm'

import {
  CONVERSION_POLLING_MAX_AGE_MS,
  conversionPollDelayMs,
} from '~domain/conversions/conversion'
import { withTx, type Executor } from '~server/db/client'
import { conversions, outboxEvents } from '~server/db/schema'
import { notOwnedBy } from '~server/ops/own-records'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import {
  CONVERSION_AGGREGATE,
  CONVERSION_EVENTS,
  CONVERSION_SWEEPER,
} from './events'

const BATCH = 20

/** The condition "this conversion has a dead outbox event". */
const deadEvent = sql`exists (
  select 1 from ${outboxEvents}
   where ${outboxEvents.aggregateType} = ${CONVERSION_AGGREGATE}
     and ${outboxEvents.aggregateId} = ${conversions.id}::text
     and ${outboxEvents.status} = 'dead'
)`

/**
 * The condition "the sweeper leaves this conversion for a person", for
 * the WHERE of a query on `conversions`, as the transfer sweeper has
 * its own:
 *
 * - polled for longer than CONVERSION_POLLING_MAX_AGE_MS (counted from
 *   `polling_since`) and still submitted, which are no longer polled;
 * - submitted and held back by a dead outbox event, until a person
 *   requeues it.
 *
 * A poll that failed and is only waiting for its next try is not in
 * it. The outbox tries it again by itself. The sweeper counts these
 * under `stuck` on every run, and the ops list of stuck conversions and
 * the console's home show the same rows (countStuckConversions).
 */
export function stuckConversions(now: Date): SQL {
  const tooOld = new Date(now.getTime() - CONVERSION_POLLING_MAX_AGE_MS)
  return and(
    eq(conversions.state, 'submitted'),
    or(lte(conversions.pollingSince, tooOld), deadEvent)
  )!
}

/**
 * The conversions the sweeper leaves for a person (stuckConversions),
 * counted. The sweeper counts every one. The console's home passes the
 * person looking, and their own conversions are left out, as the ops
 * list leaves them out.
 */
export async function countStuckConversions(
  db: Executor,
  now: Date,
  viewerId?: string
): Promise<number> {
  const [{ stuck }] = await db
    .select({ stuck: sql<number>`count(*)::int` })
    .from(conversions)
    .where(
      viewerId === undefined
        ? stuckConversions(now)
        : and(
            stuckConversions(now),
            notOwnedBy(viewerId, conversions.customerId)
          )
    )
  return stuck
}

/**
 * Asks about submitted conversions once their time comes. Like the
 * order sweeper, it does not call the issuer: it counts an attempt,
 * sets when to ask next and appends a `conversion.poll` event keyed by
 * the attempt, whose handler asks under the conversion's lock. Which
 * rows are due is decided with the app's clock, the one the time to
 * ask again was worked out from. A conversion with an outbox event
 * that is not done yet is left alone (noUnfinishedEvent). One polled
 * for longer than CONVERSION_POLLING_MAX_AGE_MS since its
 * `polling_since` is no longer polled.
 * What it has to leave is counted under `stuck` (countStuckConversions).
 */
export const conversionSweeper: Sweeper = {
  name: CONVERSION_SWEEPER,
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    // Counted before this run appends anything, so a poll it is about
    // to append does not count as one that holds a conversion back
    const stuck = await countStuckConversions(db, now)
    const tooOld = new Date(now.getTime() - CONVERSION_POLLING_MAX_AGE_MS)
    let handled = 0
    while (!deadline.expired()) {
      const claimed = await withTx(db, async (tx) => {
        const due = await tx
          .select({ id: conversions.id, attempt: conversions.attempt })
          .from(conversions)
          .where(
            and(
              eq(conversions.state, 'submitted'),
              lte(conversions.nextAttemptAt, now),
              // Polled too long: left for a person
              gt(conversions.pollingSince, tooOld),
              // A poll still queued holds the next one back: leave the
              // conversion until it is done
              noUnfinishedEvent(CONVERSION_AGGREGATE, conversions.id)
            )
          )
          .orderBy(asc(conversions.nextAttemptAt), asc(conversions.id))
          .limit(BATCH)
          .for('update', { skipLocked: true })

        for (const row of due) {
          const attempt = row.attempt + 1
          await tx
            .update(conversions)
            .set({
              attempt,
              nextAttemptAt: new Date(
                now.getTime() + conversionPollDelayMs(attempt + 1)
              ),
            })
            .where(eq(conversions.id, row.id))
          await append(tx, {
            aggregateType: CONVERSION_AGGREGATE,
            aggregateId: row.id,
            type: CONVERSION_EVENTS.poll,
            key: `attempt:${attempt}`,
            payload: { conversionId: row.id, attempt },
          })
        }
        return due.length
      })
      handled += claimed
      if (claimed < BATCH) break
    }
    return { handled, stuck }
  },
}
