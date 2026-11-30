import 'server-only'

import { and, asc, count, eq, inArray, lte, not } from 'drizzle-orm'

import {
  APPLICATION_AGGREGATE,
  BACKGROUND_APPLICATION_STATES,
  CHECK_DEADLINE_MS,
  isPastCheckDeadline,
  nextCheckDelayMs,
  POLLED_APPLICATION_STATES,
} from '~domain/onboarding/application'
import type { Executor } from '~server/db/client'
import { kycApplications } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import { closeOverdueCheck } from './checks'
import { APPLICATION_EVENTS } from './events'

/** Rows claimed in one transaction. */
const BATCH_SIZE = 20

/**
 * `onboarding.check`: finds the applications whose check is due to be
 * asked about, and queues the question.
 *
 * It does not call the provider itself. For each due row it pushes
 * `next_attempt_at` forward, counts the attempt and appends a
 * `kyc_application.check_due` event, in one transaction with the row
 * claimed `FOR UPDATE SKIP LOCKED`. The call is then made by the
 * event's handler, under the lock the outbox takes per application, so
 * a poll never runs at the same time as another move of the same
 * application.
 *
 * It keeps the seven-day deadline itself (CHECK_DEADLINE_MS). A due
 * application sent longer ago than that is closed as expired here, in
 * the same transaction, and no poll is queued: the deadline must not
 * wait for a handler.
 *
 * Due is measured against the clock the run is handed, the app's own,
 * so a test that moves that clock moves this sweeper with it. Instances
 * whose clocks differ by a moment ask a moment apart, which polling
 * does not mind.
 *
 * An application with an outbox event that is not done yet is left
 * alone, so a poll that keeps failing does not queue another behind it
 * on every run (noUnfinishedEvent). One that is past the deadline
 * while held back that way waits for a person, and the run counts it
 * as stuck (stuckApplications).
 */
export const onboardingCheckSweeper: Sweeper = {
  name: 'onboarding.check',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0

    while (!deadline.expired()) {
      const claimed = await db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(kycApplications)
          .where(
            and(
              inArray(kycApplications.state, [...POLLED_APPLICATION_STATES]),
              lte(kycApplications.nextAttemptAt, now),
              // A poll still queued holds the next one back: leave the
              // application until it is done
              noUnfinishedEvent(APPLICATION_AGGREGATE, kycApplications.id)
            )
          )
          .orderBy(asc(kycApplications.nextAttemptAt))
          .limit(BATCH_SIZE)
          .for('update', { skipLocked: true })

        for (const row of due) {
          if (isPastCheckDeadline(row.submittedAt, now)) {
            // The deadline, kept here and not only in the handler
            await closeOverdueCheck(tx, row, now)
            continue
          }
          const attempt = row.attempt + 1
          await tx
            .update(kycApplications)
            .set({
              attempt,
              nextAttemptAt: new Date(
                now.getTime() + nextCheckDelayMs(attempt)
              ),
            })
            .where(eq(kycApplications.id, row.id))
          await append(tx, {
            aggregateType: APPLICATION_AGGREGATE,
            aggregateId: row.id,
            type: APPLICATION_EVENTS.checkDue,
            // The state is part of the key: the count starts again
            // when the person has finished their part
            key: `${row.submissions}:${row.state}:${attempt}`,
            payload: { submission: row.submissions, attempt },
          })
        }
        return due.length
      })

      handled += claimed
      if (claimed < BATCH_SIZE) break
    }
    return { handled, stuck: await stuckApplications(db, now) }
  },
}

/**
 * The applications past the seven-day deadline that an unfinished
 * outbox event holds back: a poll or the opening of the check that
 * keeps failing, or one that died. The sweeper cannot close them, as
 * the outbox handles an application's events in order, so they wait
 * for a person (see the runbook on stuck background work). Once the
 * event is requeued and done, the application moves on: the handler
 * or the next run closes it.
 */
export async function stuckApplications(
  db: Executor,
  now: Date
): Promise<number> {
  const [row] = await db
    .select({ stuck: count() })
    .from(kycApplications)
    .where(
      and(
        inArray(kycApplications.state, [...BACKGROUND_APPLICATION_STATES]),
        lte(
          kycApplications.submittedAt,
          new Date(now.getTime() - CHECK_DEADLINE_MS)
        ),
        not(noUnfinishedEvent(APPLICATION_AGGREGATE, kycApplications.id))
      )
    )
  return row.stuck
}
