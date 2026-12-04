import 'server-only'

import { and, eq, lte, sql } from 'drizzle-orm'

import { DEMO_SWITCH_LIFETIME_MS, DEMO_SWITCH_NOTE } from '~domain/demo/limits'
import { withTx, type Db } from '~server/db/client'
import { systemSwitches } from '~server/db/schema'
import { setSwitch } from '~server/system/switches'

/**
 * Turns off every switch that has been on for DEMO_SWITCH_LIFETIME_MS
 * or more: the emergency stop and the pauses of event types. For demo
 * mode only: runBackgroundWork calls it first, when demoMode() is on,
 * so the scheduled run and the next background run after a request
 * both clear it.
 *
 * Each one is changed as the system, with an audit row whose note says
 * why, under the same lock a person's change takes, and only if it is
 * still on and still old once that lock is held. Returns the keys it
 * turned off.
 */
export async function releaseDemoSwitches(
  db: Db,
  now: Date
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - DEMO_SWITCH_LIFETIME_MS)
  const old = await db
    .select({ key: systemSwitches.key })
    .from(systemSwitches)
    .where(
      and(eq(systemSwitches.value, true), lte(systemSwitches.updatedAt, cutoff))
    )

  const released: string[] = []
  for (const { key } of old) {
    const done = await withTx(db, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system_switch:${key}`}, 0))`
      )
      const [row] = await tx
        .select()
        .from(systemSwitches)
        .where(eq(systemSwitches.key, key))
        .for('update')
      if (!row?.value || row.updatedAt > cutoff) return false
      await setSwitch(tx, {
        key,
        value: false,
        actor: { type: 'system', id: 'system' },
        trigger: 'system',
        note: DEMO_SWITCH_NOTE,
      })
      return true
    })
    if (done) released.push(key)
  }
  return released
}
