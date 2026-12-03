import 'server-only'

import {
  and,
  asc,
  count,
  eq,
  inArray,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { statusDueEvent } from '~domain/transfers/events'
import {
  nextReturnCheckAt,
  statusCheckDelaySeconds,
} from '~domain/transfers/schedule'
import { IN_FLIGHT_STATES } from '~domain/transfers/states'
import {
  TRANSFER_AGGREGATE,
  type TransferRail,
} from '~domain/transfers/transfer'
import { withTx, type Db, type Executor } from '~server/db/client'
import { outboxEvents, transfers } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper, SweeperRegistry } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import { secondsAfter } from './moves'
import { returnWindowSeconds } from './return-window'

const BATCH = 20

/**
 * When to ask about a transfer after the check this sweep queues, or
 * null when this check is the last.
 *
 * One still under way is asked about quickly at first and then less
 * often. A settled one is only watched for a return, until its return
 * window closes. The sweeper applies that end itself: at or after it,
 * the check it queues is the last, and it never depends on a handler
 * running to stop the watch.
 */
function nextCheckAt(
  row: {
    state: string
    rail: TransferRail
    completedAt: Date | null
  },
  attempt: number,
  now: Date
): Date | null {
  if (row.state !== 'settled') {
    return secondsAfter(now, statusCheckDelaySeconds(attempt))
  }
  return nextReturnCheckAt({
    settledAt: row.completedAt ?? now,
    now,
    windowSeconds: returnWindowSeconds(row.rail),
  })
}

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
            rail: transfers.rail,
            attempt: transfers.attempt,
            resumes: transfers.resumes,
            completedAt: transfers.completedAt,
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
          await tx
            .update(transfers)
            .set({ attempt, nextAttemptAt: nextCheckAt(row, attempt, now) })
            .where(eq(transfers.id, row.id))
          await append(tx, statusDueEvent(row.id, attempt, row.resumes))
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
 * The transfers that background work cannot move on its own, and that
 * a person has to look at. The run counts them as `stuck`:
 *
 * - one still under way behind a dead outbox event. Nothing moves it
 *   until a person requeues that event (see the runbook on stuck
 *   background work).
 * - a held withdrawal behind a dead event. Its decision is an outbox
 *   event, so it stays in review with its money locked, and nothing
 *   times out.
 * - a settled bank transfer behind a dead event. Its checks for a
 *   return stop with the event, and a return the bank sends meanwhile
 *   would not be booked. This holds also when the dead event is the
 *   last check of the window, after which no next check is queued.
 * - a settled bank transfer whose answers cannot be read
 *   (`STATUS_UNREADABLE`): the watch goes on, and a person looks at why.
 * - every parked transfer. Background work stopped on purpose, and a
 *   person decides (the runbook has the query and the script).
 *
 * As a condition for the WHERE of a query on `transfers`, which the
 * console's home counts with too (src/server/ops/overview.ts).
 */
export function stuckTransfer(): SQL {
  const deadEvent = sql`exists (
    select 1 from ${outboxEvents}
     where ${outboxEvents.aggregateType} = ${TRANSFER_AGGREGATE}
       and ${outboxEvents.aggregateId} = ${transfers.id}::text
       and ${outboxEvents.status} = 'dead'
  )`
  return or(
    and(inArray(transfers.state, [...IN_FLIGHT_STATES, 'held']), deadEvent),
    and(eq(transfers.state, 'settled'), eq(transfers.rail, 'bank'), deadEvent),
    and(
      eq(transfers.state, 'settled'),
      eq(transfers.failureReason, TRANSFER_REASONS.status_unreadable)
    ),
    eq(transfers.state, 'parked')
  )!
}

/** The transfers a person has to look at (stuckTransfer), counted. */
export async function stuckTransfers(db: Executor): Promise<number> {
  const [row] = await db
    .select({ stuck: count() })
    .from(transfers)
    .where(stuckTransfer())
  return row.stuck
}

/** Adds the transfer sweepers to a registry. The app's is in work/sweepers.ts. */
export function registerTransferSweepers(
  registry: SweeperRegistry
): SweeperRegistry {
  return registry.register(transferStatusSweeper)
}
