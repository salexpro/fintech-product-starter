import 'server-only'

import { and, asc, count, eq, inArray, lte, not } from 'drizzle-orm'

import {
  BACKGROUND_BUSINESS_STATES,
  BUSINESS_APPLICATION_AGGREGATE,
  BUSINESS_APPLICATION_REASONS,
} from '~domain/business/application'
import {
  CHECK_DEADLINE_MS,
  isPastCheckDeadline,
  nextCheckDelayMs,
} from '~domain/onboarding/application'
import type { Executor, Tx } from '~server/db/client'
import { kybApplications } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import type { BusinessApplication } from './applications'
import { expireBusinessApplication } from './checks'
import { BUSINESS_APPLICATION_EVENTS } from './events'

/** Rows claimed in one transaction. */
const BATCH_SIZE = 20

/** What is due for one application: a question, or the end. */
async function sweepOne(tx: Tx, row: BusinessApplication, now: Date) {
  if (row.state !== 'checking') {
    // The applicant had the next step and let thirty days pass
    await expireBusinessApplication(
      tx,
      row,
      BUSINESS_APPLICATION_REASONS.left_unfinished,
      now
    )
    return
  }
  if (isPastCheckDeadline(row.submittedAt, now)) {
    await expireBusinessApplication(
      tx,
      row,
      BUSINESS_APPLICATION_REASONS.timed_out,
      now
    )
    return
  }
  const attempt = row.attempt + 1
  await tx
    .update(kybApplications)
    .set({
      attempt,
      nextAttemptAt: new Date(now.getTime() + nextCheckDelayMs(attempt)),
    })
    .where(eq(kybApplications.id, row.id))
  await append(tx, {
    aggregateType: BUSINESS_APPLICATION_AGGREGATE,
    aggregateId: row.id,
    type: BUSINESS_APPLICATION_EVENTS.checkDue,
    key: `${row.submissions}:${attempt}`,
    payload: { submission: row.submissions, attempt },
  })
}

/**
 * `business.check`: finds the business applications that are due. For
 * one that is being checked it queues the next question to the
 * provider, or closes it after seven days, as the sweeper of identity
 * checks does (src/server/onboarding/sweeper.ts). One that waits for the
 * applicant is closed after thirty days without a change.
 */
export const businessCheckSweeper: Sweeper = {
  name: 'business.check',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0
    while (!deadline.expired()) {
      const claimed = await db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(kybApplications)
          .where(
            and(
              inArray(kybApplications.state, [
                'checking',
                'draft',
                'needs_info',
              ]),
              lte(kybApplications.nextAttemptAt, now),
              noUnfinishedEvent(
                BUSINESS_APPLICATION_AGGREGATE,
                kybApplications.id
              )
            )
          )
          .orderBy(asc(kybApplications.nextAttemptAt))
          .limit(BATCH_SIZE)
          .for('update', { skipLocked: true })
        for (const row of due) await sweepOne(tx, row, now)
        return due.length
      })
      handled += claimed
      if (claimed < BATCH_SIZE) break
    }
    return { handled, stuck: await stuckBusinessApplications(db, now) }
  },
}

/** Applications past the deadline that an unfinished event holds back. */
async function stuckBusinessApplications(
  db: Executor,
  now: Date
): Promise<number> {
  const [row] = await db
    .select({ stuck: count() })
    .from(kybApplications)
    .where(
      and(
        inArray(kybApplications.state, [...BACKGROUND_BUSINESS_STATES]),
        lte(
          kybApplications.submittedAt,
          new Date(now.getTime() - CHECK_DEADLINE_MS)
        ),
        not(
          noUnfinishedEvent(BUSINESS_APPLICATION_AGGREGATE, kybApplications.id)
        )
      )
    )
  return row.stuck
}
