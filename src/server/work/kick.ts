import 'server-only'

import { after } from 'next/server'

import { getRouteRuntime } from '~server/http/runtime'

import { newWorkerId, runBackgroundWork } from './run'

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
 * Whether a kick's run is under way in this process, and whether a kick
 * came in meanwhile. Module state: it is per process, which is what it
 * guards, the process's pools.
 */
const kicks = { running: false, again: false }

/**
 * One kick's run, unless one is under way. Then it only asks that run
 * to go once more when it ends, so the event it came for is not left to
 * the tick when there is time for it now.
 *
 * At most one follow-up: a kick that comes in during the follow-up is
 * dropped, and the tick, or the next kick, picks up what it was for.
 * That keeps a busy instance from chaining runs onto one response
 * without end.
 */
async function runKick(run: () => Promise<void>) {
  if (kicks.running) {
    kicks.again = true
    return
  }
  kicks.running = true
  try {
    await run()
    if (kicks.again) {
      kicks.again = false
      await run()
    }
  } finally {
    kicks.running = false
    kicks.again = false
  }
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
 *
 * One kick runs at a time in a process. Each run holds a connection of
 * the process's pool while a handler works, so kicks that piled up
 * would take the connections the requests need. A kick that comes in
 * while one runs is folded into a single run after it, and any more
 * are dropped for the tick (ADR 0007). The tick and other instances are
 * not held back by this: their runs overlap, and the outbox and the
 * sweepers are built for that.
 */
export function kickBackgroundWork(options: KickOptions = {}): boolean {
  const { budgetMs = KICK_BUDGET_MS, run = runBackgroundWork } = options
  const schedule = options.schedule ?? after

  try {
    if (!getRouteRuntime().databaseConfigured) return false
    schedule(() =>
      runKick(async () => {
        const workerId = newWorkerId('kick')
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
    )
    return true
  } catch {
    // `after` throws when it is called outside a request. That is the
    // case this function promises to survive, and a kick that could not
    // be scheduled is no loss: the tick comes round.
    return false
  }
}
