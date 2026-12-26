import { sql } from 'drizzle-orm'

import type { TestDb } from '~test/setup/test-db'

/**
 * Waits until `done()` holds, or until a session of this test's database
 * waits on a lock: whichever comes first. A statement that waits for
 * another's lock is then known to wait, with no guess at how long.
 */
export async function doneOrWaitingOnLock(
  t: Pick<TestDb, 'db'>,
  done: () => boolean
) {
  for (let round = 0; round < 500; round += 1) {
    if (done()) return
    const waiting = await t.db.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`
    )
    if (waiting.rows[0].count > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Nothing finished and nothing waits on a lock')
}
