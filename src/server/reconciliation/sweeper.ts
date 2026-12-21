import 'server-only'

import { eq } from 'drizzle-orm'

import type { Db } from '~server/db/client'
import { reconSources } from '~server/db/schema'
import { deadlineAfter, type Deadline } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'

import { importNext } from './import'
import { matchLines, openMissing, type LineCursor } from './match'
import {
  BANK,
  checkScope,
  importStatus,
  openSource,
  withSource,
  type CheckScope,
} from './source'

/**
 * One round, a transaction for each step, and the deadline read before
 * each. It keeps no place of its own: a line is done when it has a
 * match or a break, so a run that is stopped anywhere is picked up by
 * the next.
 */
async function round(
  db: Db,
  deadline: Deadline,
  now: Date,
  lastSequence: number | null
): Promise<{ changed: number }> {
  let changed = 0
  const unfinished = () => ({ changed })

  let nextRunAt: Date
  for (let after = lastSequence; ;) {
    if (deadline.expired()) return unfinished()
    const answer = await importNext(db, after, now)
    const { outcome, sequence } = answer
    if (outcome === 'busy') return unfinished()
    nextRunAt = answer.nextRunAt
    if (outcome !== 'imported') break
    after = sequence
    changed += 1
  }

  let scope: CheckScope | null = null
  let after: LineCursor | null = null
  do {
    if (deadline.expired()) return unfinished()
    const page: { changed: number; next: LineCursor | null } | null =
      await withSource(db, async (tx) => {
        // Before anything is looked at, and one for the whole round: what
        // comes in meanwhile is the next one's
        scope ??= await checkScope(tx)
        return matchLines(tx, after, now)
      })
    if (!page) return unfinished()
    changed += page.changed
    after = page.next
  } while (after)

  for (;;) {
    if (deadline.expired()) return unfinished()
    const page = await withSource(db, async (tx) => {
      return scope
        ? openMissing(tx, scope.checkedTo, now)
        : { changed: 0, more: false }
    })
    if (!page) return unfinished()
    changed += page.changed
    if (!page.more) break
  }

  // Last, so that a round that was cut off is still due
  await withSource(db, (tx) =>
    tx
      .update(reconSources)
      .set({ nextRunAt, checkedAt: now, ...scope })
      .where(eq(reconSources.source, BANK))
  )
  return { changed }
}

/**
 * Compares the ledger with the bank: imports the statements that have
 * come out, matches their lines with journals, and opens or clears
 * breaks. Every fifteen minutes, and sooner while a round was cut off.
 * It never posts a journal (docs/reconciliation.md).
 *
 * `stuck` is 1 while the import needs a person: a statement was
 * refused, or none has come for 36 hours.
 */
export const reconciliationSweeper: Sweeper = {
  name: 'reconciliation.bank',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let status = await importStatus(db, now)
    let changed = 0
    if (status.nextRunAt === null || status.nextRunAt <= now) {
      if (status.nextRunAt === null) await openSource(db, now)
      ;({ changed } = await round(db, deadline, now, status.lastSequence))
      status = await importStatus(db, now)
    }
    return { handled: changed, stuck: status.problem ? 1 : 0 }
  },
}
