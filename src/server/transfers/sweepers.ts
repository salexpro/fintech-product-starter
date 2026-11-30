import 'server-only'

import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'

import { statusDueEvent } from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  RETURN_WATCH_INTERVAL_SECONDS,
  statusCheckDelaySeconds,
} from '~domain/transfers/schedule'
import { IN_FLIGHT_STATES, isInFlightState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { withTx, type Db } from '~server/db/client'
import { outboxEvents, transfers } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper, SweeperRegistry } from '~server/work/sweepers'

import { parkTransfer, secondsFromNow } from './moves'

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
 * transaction. Whether a row is due is decided on the database's
 * clock, so every instance agrees.
 */
export const transferStatusSweeper: Sweeper = {
  name: 'transfers.status_checks',
  async run(db: Db, { budgetMs }) {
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
          .where(lte(transfers.nextAttemptAt, sql`now()`))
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
            .set({ attempt, nextAttemptAt: secondsFromNow(wait) })
            .where(eq(transfers.id, row.id))
          await append(tx, statusDueEvent(row.id, attempt))
        }
        return due.length
      })

      handled += queued
      if (queued < BATCH) break
    }
    return { handled }
  },
}

/**
 * Parks the transfers the outbox has given up on.
 *
 * An event that fails on every attempt is marked dead, and a dead
 * event holds back the later events of its transfer. Nothing would
 * move such a transfer again, and nothing would say so. This sweeper
 * finds a transfer that is still under way and has a dead event, and
 * parks it for a person. It changes the row itself, under the row's
 * lock, because an outbox event of its own would wait behind the dead
 * one.
 *
 * Nothing is undone. The customer keeps seeing "processing", and what
 * was set aside stays set aside until someone has looked.
 */
export const transferParkSweeper: Sweeper = {
  name: 'transfers.park_stuck',
  async run(db: Db, { budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0

    while (!deadline.expired()) {
      const parked = await withTx(db, async (tx) => {
        const stuck = await tx
          .select()
          .from(transfers)
          .where(
            and(
              inArray(transfers.state, [...IN_FLIGHT_STATES]),
              sql`exists (
                select 1 from ${outboxEvents}
                 where ${outboxEvents.aggregateType} = ${TRANSFER_AGGREGATE}
                   and ${outboxEvents.aggregateId} = ${transfers.id}::text
                   and ${outboxEvents.status} = 'dead'
              )`
            )
          )
          .orderBy(asc(transfers.createdAt))
          .limit(BATCH)
          .for('update', { skipLocked: true })

        for (const transfer of stuck) {
          // Read under the lock, so the state is the one that holds now
          if (!isInFlightState(transfer.kind, transfer.state)) continue
          await parkTransfer(tx, transfer, {
            reason: TRANSFER_REASONS.background_work_gave_up,
          })
        }
        return stuck.length
      })

      handled += parked
      if (parked < BATCH) break
    }
    return { handled }
  },
}

/** Adds the transfer sweepers to a registry. The app's is in work/sweepers.ts. */
export function registerTransferSweepers(
  registry: SweeperRegistry
): SweeperRegistry {
  return registry.register(transferStatusSweeper).register(transferParkSweeper)
}
