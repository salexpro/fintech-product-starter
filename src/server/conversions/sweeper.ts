import 'server-only'

import { and, asc, eq, gt, lte, or, sql } from 'drizzle-orm'

import {
  CONVERSION_POLLING_MAX_AGE_MS,
  conversionPollDelayMs,
} from '~domain/conversions/conversion'
import { withTx, type Executor } from '~server/db/client'
import { conversions, outboxEvents } from '~server/db/schema'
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
 * The conversions the sweeper leaves for a person, counted on every
 * run, as the transfer sweeper counts its own:
 *
 * - polled for longer than CONVERSION_POLLING_MAX_AGE_MS (counted from
 *   `polling_since`) and still submitted, which are no longer polled;
 * - submitted and held back by a dead outbox event, until a person
 *   requeues it.
 *
 * A poll that failed and is only waiting for its next try is not
 * counted. The outbox tries it again by itself.
 */
export async function countStuck(db: Executor, now: Date): Promise<number> {
  const tooOld = new Date(now.getTime() - CONVERSION_POLLING_MAX_AGE_MS)
  const [{ stuck }] = await db
    .select({ stuck: sql<number>`count(*)::int` })
    .from(conversions)
    .where(
      and(
        eq(conversions.state, 'submitted'),
        or(lte(conversions.pollingSince, tooOld), deadEvent)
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
 * What it has to leave is counted under `stuck` (countStuck).
 */
export const conversionSweeper: Sweeper = {
  name: CONVERSION_SWEEPER,
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    // Counted before this run appends anything, so a poll it is about
    // to append does not count as one that holds a conversion back
    const stuck = await countStuck(db, now)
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
