import 'server-only'

import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  lte,
  or,
  sql,
} from 'drizzle-orm'

import { statusDueEvent } from '~domain/transfers/events'
import {
  RETURN_WATCH_INTERVAL_SECONDS,
  statusCheckDelaySeconds,
} from '~domain/transfers/schedule'
import { IN_FLIGHT_STATES } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { withTx, type Db, type Executor } from '~server/db/client'
import { outboxEvents, transfers } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper, SweeperRegistry } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import { secondsAfter } from './moves'

const BATCH = 20

/**
 * Finds the transfers whose next status check is due and queues the
 * check.
 *
 * It does not call the provider itself. For each due row it counts the
 * check, pushes `next_attempt_at` forward and appends an outbox event
 * keyed by the number of the check. The event's handler then asks the
 * provider under the lock of the transfer, in line with the transfer's
 * other events. So a slow provider never holds up this sweep, and two
 * runs that overlap cannot ask twice for one check.
 *
 * Rows are claimed with FOR UPDATE SKIP LOCKED, a small batch per
 * transaction. Whether a row is due is decided on the app's clock, the
 * one `next_attempt_at` is written with, so a test that moves that
 * clock makes transfers due with it.
 *
 * A transfer with an outbox event that is not done yet is left alone
 * (noUnfinishedEvent): its next check would only queue behind that
 * event. This holds for a settled transfer watched for a return as for
 * one still under way. Either one whose event is dead waits for a
 * person to requeue the event, and is counted in `stuck` until then
 * (stuckTransfers). Nothing of it is changed here.
 */
export const transferStatusSweeper: Sweeper = {
  name: 'transfers.status_checks',
  async run(db: Db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0

    while (!deadline.expired()) {
      const queued = await withTx(db, async (tx) => {
        const due = await tx
          .select({
            id: transfers.id,
            state: transfers.state,
            attempt: transfers.attempt,
          })
          .from(transfers)
          .where(
            and(
              lte(transfers.nextAttemptAt, now),
              noUnfinishedEvent(TRANSFER_AGGREGATE, transfers.id)
            )
          )
          .orderBy(asc(transfers.nextAttemptAt))
          .limit(BATCH)
          .for('update', { skipLocked: true })

        for (const row of due) {
          const attempt = row.attempt + 1
          // A settled transfer is only watched for a late return, at a
          // steady pace. One still under way is asked about quickly at
          // first and then less often.
          const wait =
            row.state === 'settled'
              ? RETURN_WATCH_INTERVAL_SECONDS
              : statusCheckDelaySeconds(attempt)
          await tx
            .update(transfers)
            .set({ attempt, nextAttemptAt: secondsAfter(now, wait) })
            .where(eq(transfers.id, row.id))
          await append(tx, statusDueEvent(row.id, attempt))
        }
        return due.length
      })

      handled += queued
      if (queued < BATCH) break
    }
    return { handled, stuck: await stuckTransfers(db) }
  },
}

/**
 * The transfers that a dead outbox event holds back. Nothing moves them
 * until a person requeues that event (see the runbook on stuck
 * background work), so the run counts them as stuck:
 *
 * - one still under way, which background work would move on by itself,
 * - a settled bank transfer still watched for a return. Its checks
 *   stop with the dead event, and a return the bank sends meanwhile
 *   would not be booked.
 */
export async function stuckTransfers(db: Executor): Promise<number> {
  const [row] = await db
    .select({ stuck: count() })
    .from(transfers)
    .where(
      and(
        or(
          inArray(transfers.state, [...IN_FLIGHT_STATES]),
          and(
            eq(transfers.state, 'settled'),
            isNotNull(transfers.nextAttemptAt)
          )
        ),
        sql`exists (
          select 1 from ${outboxEvents}
           where ${outboxEvents.aggregateType} = ${TRANSFER_AGGREGATE}
             and ${outboxEvents.aggregateId} = ${transfers.id}::text
             and ${outboxEvents.status} = 'dead'
        )`
      )
    )
  return row.stuck
}

/** Adds the transfer sweepers to a registry. The app's is in work/sweepers.ts. */
export function registerTransferSweepers(
  registry: SweeperRegistry
): SweeperRegistry {
  return registry.register(transferStatusSweeper)
}
