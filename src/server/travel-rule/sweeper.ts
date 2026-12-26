import 'server-only'

import { and, asc, eq, lte } from 'drizzle-orm'

import { travelRuleDueEvent } from '~domain/transfers/events'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { exchangeCheckDelaySeconds } from '~domain/travel-rule/record'
import { withTx } from '~server/db/client'
import { travelRuleRecords } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

const BATCH = 20

/**
 * `travel_rule.answers`: finds the records that wait for a provider's
 * answer and are due, and queues the next question for each, as the
 * status sweeper does for a payout. The handler asks under the lock of
 * the transfer (./handler.ts).
 *
 * The last question comes at the deadline (`answer_due_at`), and the
 * handler gives the record to a person when that one is not answered
 * either. A record held back by a dead event is not counted here: its
 * transfer is in flight behind that event, and the status sweeper
 * counts it as stuck.
 */
export const travelRuleSweeper: Sweeper = {
  name: 'travel_rule.answers',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0
    while (!deadline.expired()) {
      const queued = await withTx(db, async (tx) => {
        const due = await tx
          .select()
          .from(travelRuleRecords)
          .where(
            and(
              eq(travelRuleRecords.state, 'sent'),
              lte(travelRuleRecords.nextAttemptAt, now),
              noUnfinishedEvent(
                TRANSFER_AGGREGATE,
                travelRuleRecords.transferId
              )
            )
          )
          .orderBy(asc(travelRuleRecords.nextAttemptAt))
          .limit(BATCH)
          .for('update', { skipLocked: true })
        for (const row of due) {
          const steps = row.steps + 1
          const next = now.getTime() + exchangeCheckDelaySeconds(steps) * 1000
          const last = row.answerDueAt!.getTime()
          await tx
            .update(travelRuleRecords)
            .set({
              steps,
              nextAttemptAt: new Date(
                now.getTime() < last ? Math.min(next, last) : next
              ),
            })
            .where(eq(travelRuleRecords.transferId, row.transferId))
          await append(tx, travelRuleDueEvent(row.transferId, steps))
        }
        return due.length
      })
      handled += queued
      if (queued < BATCH) break
    }
    return { handled }
  },
}
