import 'server-only'

import { and, asc, eq, gt, lte, not, or, sql } from 'drizzle-orm'

import {
  CONVERSION_POLLING_MAX_AGE_MS,
  conversionPollDelayMs,
} from '~domain/conversions/conversion'
import { withTx, type Executor } from '~server/db/client'
import { conversions } from '~server/db/schema'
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

const free = noUnfinishedEvent(CONVERSION_AGGREGATE, conversions.id)

/**
 * The conversions the sweeper leaves for a person, counted on every
 * run:
 *
 * - placed longer ago than CONVERSION_POLLING_MAX_AGE_MS and still
 *   submitted, which are no longer polled;
 * - due for a poll and held back by an unfinished outbox event, such as
 *   a dead one, until a person requeues it.
 */
async function countStuck(db: Executor, now: Date): Promise<number> {
  const tooOld = new Date(now.getTime() - CONVERSION_POLLING_MAX_AGE_MS)
  const [{ stuck }] = await db
    .select({ stuck: sql<number>`count(*)::int` })
    .from(conversions)
    .where(
      and(
        eq(conversions.state, 'submitted'),
        or(
          lte(conversions.createdAt, tooOld),
          and(lte(conversions.nextAttemptAt, now), not(free))
        )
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
 * that is not done yet is left alone (noUnfinishedEvent). One placed
 * longer ago than CONVERSION_POLLING_MAX_AGE_MS is no longer polled.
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
              // Too old to poll: left for a person
              gt(conversions.createdAt, tooOld),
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
