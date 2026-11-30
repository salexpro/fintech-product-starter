import 'server-only'

import { after } from 'next/server'

import { getRouteRuntime } from '~server/http/runtime'

import { runBackgroundWork } from './run'

/** How long a kick may work. Short: it shares its function with a request. */
export const KICK_BUDGET_MS = 2_500

export interface KickOptions {
  /** Defaults to KICK_BUDGET_MS. */
  budgetMs?: number
  /**
   * Runs a task once the response has been sent. Defaults to `after`
   * from next/server. Tests pass their own.
   */
  schedule?: (task: () => Promise<void>) => void
  /** Defaults to runBackgroundWork. Tests pass their own. */
  run?: typeof runBackgroundWork
}

/**
 * Asks for a short run of background work once the response of the
 * current request has been sent. It returns at once, and says whether a
 * run was scheduled.
 *
 * Who calls it:
 *
 * - A write route, after it appended an outbox event. Call it anywhere
 *   in the handler: the run starts after the response, and the response
 *   is sent after the route's transaction has committed, so the run
 *   sees the event.
 * - A read route, while the thing it returns is still pending. A
 *   customer who is watching a transfer keeps it moving.
 *
 * It is a convenience and never a guarantee. The scheduled tick picks
 * up whatever a kick missed (ADR 0007). So it does nothing, and does
 * not throw, when there is nothing to schedule on:
 *
 * - outside a request, as in a unit test, an integration test that
 *   calls a service directly, the seed or a script
 * - on a deployment without a database
 *
 * A run that fails is logged. It cannot fail the request, which has
 * been answered by then.
 */
export function kickBackgroundWork(options: KickOptions = {}): boolean {
  const { budgetMs = KICK_BUDGET_MS, run = runBackgroundWork } = options
  const schedule = options.schedule ?? after

  try {
    if (!getRouteRuntime().databaseConfigured) return false
    schedule(async () => {
      const workerId = `kick:${crypto.randomUUID()}`
      try {
        await run(getRouteRuntime().db, { budgetMs, workerId })
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'work.kick.failed',
            workerId,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
          })
        )
      }
    })
    return true
  } catch {
    // `after` throws when it is called outside a request. That is the
    // case this function promises to survive, and a kick that could not
    // be scheduled is no loss: the tick comes round.
    return false
  }
}
