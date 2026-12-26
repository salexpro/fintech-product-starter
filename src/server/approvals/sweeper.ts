import 'server-only'

import { and, asc, eq, lte, not, or } from 'drizzle-orm'

import { withTx } from '~server/db/client'
import { approvalRequests } from '~server/db/schema'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'

import { closeApproval, lapseReasonOf, subjectUnchanged } from './store'

const BATCH = 20

/**
 * How old a session is before the sweep believes it. What it closes stays
 * closed, and a password without a code opens one for some milliseconds.
 */
const SESSION_COUNTS_AFTER_MS = 5_000

/**
 * `approvals.lapse`: closes the requests nobody can approve any more,
 * because their time ran out or their record changed. It only tidies
 * the queue. An approval checks both for itself.
 *
 * It locks the request and not its record. A version only goes up, so a
 * record that has changed stays changed. Roles can change back, and the
 * request then lapses all the same.
 */
export const approvalSweeper: Sweeper = {
  name: 'approvals.lapse',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    const sessionsBefore = new Date(now.getTime() - SESSION_COUNTS_AFTER_MS)
    const lapsed = and(
      eq(approvalRequests.state, 'pending'),
      or(
        lte(approvalRequests.expiresAt, now),
        not(subjectUnchanged(sessionsBefore))
      )
    )
    let handled = 0
    // Most runs find none, and then cost one statement
    if ((await db.$count(approvalRequests, lapsed)) === 0) return { handled }
    while (!deadline.expired()) {
      const found = await withTx(db, async (tx) => {
        const rows = await tx
          .select()
          .from(approvalRequests)
          .where(lapsed)
          .orderBy(asc(approvalRequests.requestedAt))
          .limit(BATCH)
          .for('update', { skipLocked: true })
        for (const row of rows) {
          const lapseReason = await lapseReasonOf(tx, row, now)
          if (!lapseReason) continue
          await closeApproval(tx, row, {
            to: 'lapsed',
            by: null,
            lapseReason,
            now,
          })
          handled += 1
        }
        return rows.length
      })
      if (found < BATCH) break
    }
    return { handled }
  },
}
