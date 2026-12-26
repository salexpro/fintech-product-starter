import 'server-only'

import type { Db } from '~server/db/client'
import { describeError, stackFrames } from '~server/describe-error'
import { deadlineAfter } from '~server/work/budget'

import { sendMessages } from './send'
import { look } from './watch'

export { noteJobs } from './jobs'
export { endScheduledRun } from './outside'

/** What the watch did in one run of background work. */
export interface WatchRun {
  /**
   * - `done`: it looked, or it was not time to
   * - `failed`: it threw. The error is in the log
   */
  status: 'done' | 'failed'
  /** Problems found that were not known. */
  opened: number
  /** Problems that are over. */
  closed: number
  /** Messages the channel took. */
  sent: number
}

/** A run that did not look. */
export const NOT_WATCHED: WatchRun = {
  status: 'done',
  opened: 0,
  closed: 0,
  sent: 0,
}

/**
 * Looks at the platform, and tells somebody what is wrong with it.
 *
 * Background work runs this first, and the emergency stop does not hold it
 * back: an alert about the stop cannot wait behind it. It sends its own
 * messages for the same reason, and never through the outbox.
 *
 * A failure in here is logged and counted, and the money's work goes on.
 * The watcher outside is not called then (endScheduledRun).
 */
export async function runWatch(
  db: Db,
  input: {
    now: Date
    workerId: string
    /** After this long it sends no further message. */
    budgetMs: number
  }
): Promise<WatchRun> {
  const run = { ...NOT_WATCHED }
  // Each by itself: what is written still gets out when a look fails
  const attempt = async (part: () => Promise<void>) => {
    try {
      await part()
    } catch (error) {
      run.status = 'failed'
      console.error(
        JSON.stringify({
          event: 'work.alerts.failed',
          workerId: input.workerId,
          error: describeError(error),
          stack: stackFrames(error),
        })
      )
    }
  }
  await attempt(async () => {
    Object.assign(run, await look(db, input.now))
  })
  await attempt(async () => {
    const deadline = deadlineAfter(input.budgetMs)
    run.sent = await sendMessages(db, input.now, deadline)
  })
  return run
}
