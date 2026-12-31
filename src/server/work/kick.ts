import 'server-only'

import { after } from 'next/server'

import { describeError, stackFrames } from '~server/describe-error'
import { getRouteRuntime } from '~server/http/runtime'

import { isQuiet } from './quiet'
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
 * How long past its budget a kick's run may go before the next kick
 * takes it for dead. The budget is checked between units of work, so a
 * slow handler can take a run past it, but not by this much.
 */
export const KICK_STALE_MARGIN_MS = 30_000

/**
 * The kick's run under way in this process, if any, and whether a kick
 * came in meanwhile. Module state: it is per process, which is what it
 * guards, the process's pools. `token` tells one run from the next, so
 * a run that was taken for dead and ends after all leaves the state of
 * the one after it alone.
 */
const kicks: {
  token: symbol | null
  startedAt: number
  budgetMs: number
  again: boolean
} = { token: null, startedAt: 0, budgetMs: 0, again: false }

/**
 * One kick's run, unless one is under way. Then it only asks that run
 * to go once more when it ends, so the event it came for is not left to
 * the tick when there is time for it now.
 *
 * At most one follow-up: a kick that comes in during the follow-up is
 * dropped, and the tick, or the next kick, picks up what it was for.
 * That keeps a busy instance from chaining runs onto one response
 * without end.
 *
 * A run that never ends, such as one stuck on a call that never
 * answers, does not turn kicks off for the life of the process. Once
 * it has gone its budget and KICK_STALE_MARGIN_MS past its start, the
 * next kick takes it for dead and runs. The stuck run holds at most its
 * own connection, and the outbox takes its claim back as stale.
 */
async function runKick(budgetMs: number, run: () => Promise<void>) {
  const now = Date.now()
  const busy =
    kicks.token !== null &&
    now - kicks.startedAt <= kicks.budgetMs + KICK_STALE_MARGIN_MS
  if (busy) {
    kicks.again = true
    return
  }
  const token = Symbol('kick')
  Object.assign(kicks, { token, startedAt: now, budgetMs, again: false })
  try {
    await run()
    if (kicks.token === token && kicks.again) {
      kicks.again = false
      kicks.startedAt = Date.now()
      await run()
    }
  } finally {
    if (kicks.token === token) {
      Object.assign(kicks, { token: null, again: false })
    }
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
 * - while a page is drawn, which asks the same routes (quiet.ts)
 *
 * A run that fails is logged. It cannot fail the request, which has
 * been answered by then.
 *
 * One kick runs at a time in a process. Each run holds a connection of
 * the process's pool while a handler works, so kicks that piled up
 * would take the connections the requests need. A kick that comes in
 * while one runs is folded into a single run after it, and any more
 * are dropped for the tick (ADR 0007). A run that never ends is taken
 * for dead after its budget and a margin, so it cannot turn kicks off.
 * The tick and other instances are not held back by this: their runs
 * overlap, and the outbox and the sweepers are built for that.
 */
export function kickBackgroundWork(options: KickOptions = {}): boolean {
  const { budgetMs = KICK_BUDGET_MS, run = runBackgroundWork } = options
  const schedule = options.schedule ?? after
  if (isQuiet()) return false

  try {
    if (!getRouteRuntime().databaseConfigured) return false
    schedule(() =>
      runKick(budgetMs, async () => {
        const workerId = newWorkerId('kick')
        try {
          await run(getRouteRuntime().db, { budgetMs, workerId })
        } catch (error) {
          console.error(
            JSON.stringify({
              event: 'work.kick.failed',
              workerId,
              error: describeError(error),
              stack: stackFrames(error),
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
