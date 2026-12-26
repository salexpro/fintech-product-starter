import type { Db, Executor } from '~server/db/client'
import {
  runCronDailyContract,
  runCronDailyGetContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  newWorkerId,
  purgeExpiredRows,
  runBackgroundWork,
  TICK_BUDGET_MS,
} from '~server/work'

// Room for the budget, and for a handler that is slow to finish
export const maxDuration = 60

/**
 * The daily job: clears out expired rows, then does what the tick does.
 * On a plan where the platform runs a cron job once a day at most, this
 * is the one run of background work that is certain to happen, so it
 * is not only a clean-up.
 */
async function daily(input: { db: Executor; now: Date; requestId: string }) {
  // A cron route is handed the pool, not a transaction
  const db = input.db as Db
  const purged = await purgeExpiredRows(db, input.now)
  const work = await runBackgroundWork(db, {
    budgetMs: TICK_BUDGET_MS,
    workerId: newWorkerId('daily', input.requestId),
    isScheduled: true,
  })
  return { status: 200 as const, body: { purged, work } }
}

export const POST = defineRoute(runCronDailyContract)(daily)

// The platform's own scheduler calls its cron jobs with GET (vercel.json)
export const GET = defineRoute(runCronDailyGetContract)(daily)
