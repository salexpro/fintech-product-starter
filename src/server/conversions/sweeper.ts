import 'server-only'

import { and, asc, eq, lte } from 'drizzle-orm'

import { conversionPollDelayMs } from '~domain/conversions/conversion'
import { withTx } from '~server/db/client'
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

/**
 * Asks about submitted conversions once their time comes. Like the
 * order sweeper, it does not call the issuer: it counts an attempt,
 * sets when to ask next and appends a `conversion.poll` event keyed by
 * the attempt, whose handler asks under the conversion's lock. Which
 * rows are due is decided with the app's clock, the one the time to
 * ask again was worked out from. A conversion with an outbox event
 * that is not done yet is left alone (noUnfinishedEvent).
 */
export const conversionSweeper: Sweeper = {
  name: CONVERSION_SWEEPER,
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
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
    return { handled, stuck: 0 }
  },
}
