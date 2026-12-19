import 'server-only'

import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { Db } from '~server/db/client'
import { demoMode } from '~server/demo/mode'
import { releaseDemoSwitches } from '~server/demo/switches'
import { getRouteRuntime } from '~server/http/runtime'
import {
  describeError,
  drain,
  stackFrames,
  type DrainResult,
} from '~server/outbox/drain'
import { outboxHandlers, type HandlerRegistry } from '~server/outbox/handlers'
import { isSwitchOn } from '~server/system/switches'

import { deadlineAfter } from './budget'
import { sweepers as appSweepers, type SweeperRegistry } from './sweepers'

export interface BackgroundWorkOptions {
  /**
   * How long the run may take. Set it below the time limit of the
   * function it runs in. It is checked between units of work, so a slow
   * handler can take the run past it.
   */
  budgetMs: number
  /**
   * A name for this run, recorded on the outbox events it claims.
   * Unique: make it with newWorkerId.
   */
  workerId: string
  /** Defaults to the app's outbox handlers. Tests pass their own. */
  handlers?: HandlerRegistry
  /** Defaults to the app's sweepers. Tests pass their own. */
  sweepers?: SweeperRegistry
  /**
   * The clock each sweeper is handed a reading of. Defaults to the
   * app's own, the one routes use, so a test that moves that clock
   * moves the sweepers with it.
   */
  now?: () => Date
  /** Most outbox events claimed at a time. */
  batchSize?: number
}

/** What one sweeper did in a run. */
export interface SweeperRun {
  name: string
  /** Rows it moved along. Zero unless it finished. */
  handled: number
  /**
   * Rows past a deadline of their flow that it had to leave, because an
   * outbox event of theirs is unfinished. They wait for a person.
   */
  stuck: number
  /**
   * - `done`: it ran to its end
   * - `failed`: it threw. The error is in the log
   * - `skipped`: it did not run: the stop was on, or no time was left
   */
  status: 'done' | 'failed' | 'skipped'
}

export interface BackgroundWorkResult {
  /** True when the emergency stop was on. Nothing ran from that point. */
  stopped: boolean
  /** True when work was left because the budget ran out. */
  outOfTime: boolean
  /** What the outbox drain did. */
  outbox: DrainResult
  /** What each sweeper did, in the order they ran. */
  sweepers: SweeperRun[]
  /** Rows the sweepers moved along, all together. */
  handled: number
  /** Overdue rows the sweepers had to leave, all together. */
  stuck: number
  /** Sweepers that threw. */
  failed: number
}

/**
 * The outbox gets at most this share of the budget when there are
 * sweepers to run after it. Without the cap a busy outbox would take
 * every run whole, and nothing would ever ask a provider for a status.
 */
export const OUTBOX_BUDGET_SHARE = 0.6

const DEFAULT_BATCH_SIZE = 20

/**
 * The budget of a scheduled run. Well under the 60 seconds the cron
 * routes ask their function for, so a handler that is slow to finish
 * still fits.
 */
export const TICK_BUDGET_MS = 20_000

/**
 * A worker id for one run: what started it, then a part that is new
 * every time. A request id can go in between, to find the run's lines
 * next to its request's in the log, but it is never the only part. A
 * caller can send the same request id twice, and two drains under one
 * name start each other's claims and miscount what they did.
 */
export function newWorkerId(trigger: string, requestId?: string): string {
  return [trigger, requestId, crypto.randomUUID()]
    .filter((part) => part !== undefined && part !== '')
    .join(':')
}

/**
 * One run of everything that happens after a request: the outbox is
 * drained, then each sweeper moves along the rows of its flow that are
 * due. It returns what it did, as counts.
 *
 * Runs may overlap, and are safe when they do. The triggers are a kick
 * after a write, a kick from a status poll and the scheduled tick, and
 * none of them has to be reliable alone (ADR 0007). Kicks run one at a
 * time in a process (kick.ts), so their runs do not pile up on the
 * process's pool.
 *
 * - **The budget.** The outbox goes first, with a share of the budget.
 *   The sweepers split what is left evenly: each gets the remaining
 *   time divided by the sweepers still to run, so the first cannot
 *   starve the last.
 * - **In demo mode** a switch that has been on for ten minutes is
 *   turned back off first (src/server/demo/switches.ts).
 * - **The emergency stop.** The `outbox_paused` switch stops all of
 *   it, not only the drain. It is read before every outbox batch and
 *   before every sweeper, so turning it on takes effect within one unit
 *   of work. Events and due rows stay where they are, and are handled
 *   once it is off.
 * - **A sweeper that throws** is logged and counted, and the others
 *   still run.
 *
 * A failure of the run itself, such as the database being unreachable,
 * is thrown to the caller.
 */
export async function runBackgroundWork(
  db: Db,
  options: BackgroundWorkOptions
): Promise<BackgroundWorkResult> {
  const deadline = deadlineAfter(options.budgetMs)
  const clock = options.now ?? (() => getRouteRuntime().now())
  const list = (options.sweepers ?? appSweepers).all()

  // The demo turns a switch a visitor left on back off, before it is read
  if (demoMode()) await releaseDemoSwitches(db, clock())

  const outbox = await drain(db, {
    budgetMs:
      list.length > 0
        ? Math.floor(options.budgetMs * OUTBOX_BUDGET_SHARE)
        : options.budgetMs,
    batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE,
    workerId: options.workerId,
    handlers: options.handlers ?? outboxHandlers,
    // Webhooks wait on other systems, so the webhook sweeper drains
    // them after the rest, with its own share (src/server/integrations)
    lane: 'main',
  })

  const runs: SweeperRun[] = []
  let stopped = outbox.stopped
  let outOfTime = outbox.outOfTime

  for (const [index, sweeper] of list.entries()) {
    const skip = () =>
      runs.push({ name: sweeper.name, handled: 0, stuck: 0, status: 'skipped' })

    if (stopped) {
      skip()
      continue
    }
    if (deadline.expired()) {
      outOfTime = true
      skip()
      continue
    }
    // Read before every sweeper, as the drain reads it before every
    // batch: a stop then takes effect within one unit of work
    if (await isSwitchOn(db, OUTBOX_PAUSED_SWITCH)) {
      stopped = true
      skip()
      continue
    }

    // An even split of what is left among the sweepers still to run
    const budgetMs = Math.floor(deadline.remainingMs() / (list.length - index))
    try {
      const { handled, stuck = 0 } = await sweeper.run(db, {
        now: clock(),
        budgetMs,
      })
      runs.push({ name: sweeper.name, handled, stuck, status: 'done' })
    } catch (error) {
      // One sweeper's failure is not the others'. The log has the
      // detail, and the count tells whoever reads the result to look.
      console.error(
        JSON.stringify({
          event: 'work.sweeper.failed',
          sweeper: sweeper.name,
          workerId: options.workerId,
          error: describeError(error),
          stack: stackFrames(error),
        })
      )
      runs.push({ name: sweeper.name, handled: 0, stuck: 0, status: 'failed' })
    }
  }

  return {
    stopped,
    outOfTime,
    outbox,
    sweepers: runs,
    handled: runs.reduce((sum, run) => sum + run.handled, 0),
    stuck: runs.reduce((sum, run) => sum + run.stuck, 0),
    failed: runs.filter((run) => run.status === 'failed').length,
  }
}
