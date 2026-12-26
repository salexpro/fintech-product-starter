import 'server-only'

import { and, lte, notInArray, or, sql } from 'drizzle-orm'

import type { Db } from '~server/db/client'
import { failingJobs } from '~server/db/schema'

import { isAhead } from './limits'

/** How a job of background work came out of one run (SweeperRun). */
export interface JobRun {
  name: string
  status: 'done' | 'failed' | 'skipped'
}

/**
 * How long a job has to go without a failure before it is forgotten. One good
 * run says little: while another run stumbles over a row, that row is locked,
 * and the job finds nothing to do.
 */
const FORGET_AFTER_MS = 10 * 60_000

/**
 * Notes which jobs failed in a run, for the watch. A job that throws moves
 * nothing on, and nothing else shows it: its records only wait.
 */
export async function noteJobs(
  db: Db,
  runs: readonly JobRun[],
  now: Date
): Promise<void> {
  const named = (status: JobRun['status']) =>
    runs.filter((run) => run.status === status).map(({ name }) => name)
  const failed = named('failed')
  // One that was skipped says nothing new. Any other went well, or is no
  // longer part of the app
  await db
    .delete(failingJobs)
    .where(
      and(
        notInArray(failingJobs.name, [...failed, ...named('skipped')]),
        or(
          lte(failingJobs.lastAt, new Date(+now - FORGET_AFTER_MS)),
          isAhead(failingJobs.lastAt, now)
        )
      )
    )
  if (failed.length === 0) return
  await db
    .insert(failingJobs)
    .values(failed.map((name) => ({ name, since: now, lastAt: now })))
    .onConflictDoUpdate({
      target: failingJobs.name,
      set: {
        lastAt: now,
        // Not later than now, when the first was noted by a clock ahead
        since: sql`least(${failingJobs.since}, excluded.since)`,
      },
    })
}
