import type { Db } from '~server/db/client'
import { runCronTickContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { newWorkerId, runBackgroundWork, TICK_BUDGET_MS } from '~server/work'

// Room for the budget, and for a handler that is slow to finish
export const maxDuration = 60

/**
 * The scheduled tick: one run of background work. It catches what no
 * request was there to kick: a retry whose wait has passed, a transfer
 * nobody is watching. A workflow calls it every 15 minutes
 * (.github/workflows/tick.yml).
 */
export const POST = defineRoute(runCronTickContract)(
  async ({ db, requestId }) => ({
    status: 200,
    // A cron route is handed the pool, not a transaction
    body: await runBackgroundWork(db as Db, {
      budgetMs: TICK_BUDGET_MS,
      workerId: newWorkerId('tick', requestId),
    }),
  })
)
