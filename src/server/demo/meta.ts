import 'server-only'

import { sql } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { demoMetaTable } from '~server/db/schema'

/**
 * The demo database's own record, in the table `demo_meta`, which
 * holds one row at most.
 *
 * THE RULE. Destructive demo work, such as the nightly reset that
 * empties the database and builds the demo world again, runs only when
 * both of these hold:
 *
 *   1. demoMode() is on (src/server/demo/mode.ts), and
 *   2. this row exists: demoMeta(db) is not null.
 *
 * Either one alone is not enough. Demo mode is a setting, and a
 * setting can be copied to the wrong deployment. The row is written
 * only by `pnpm demo:seed`, which refuses outside demo mode, so a
 * database becomes the demo's only on purpose. `pnpm db:seed` never
 * writes it. Check both inside the transaction that does the work,
 * and do nothing when either is missing.
 */

/** What `demo_meta` says about this database. */
export interface DemoMeta {
  /** 1 when the database was set up, and one more after each reset. */
  epoch: number
  /** When `pnpm demo:seed` first set this database up. */
  seededAt: Date
  /** When the last reset finished. Null until the first one. */
  resetAt: Date | null
}

const columns = {
  epoch: demoMetaTable.epoch,
  seededAt: demoMetaTable.seededAt,
  resetAt: demoMetaTable.resetAt,
}

/** The demo database's record, or null in any other database. */
export async function demoMeta(db: Executor): Promise<DemoMeta | null> {
  const [row] = await db.select(columns).from(demoMetaTable).limit(1)
  return row ?? null
}

/**
 * Makes this database the demo's: writes its record with epoch 1, if
 * there is none yet. A database that already has one keeps it as it
 * is. Returns the record. Only `pnpm demo:seed` calls it.
 */
export async function markDemoDatabase(
  tx: Executor,
  now: Date
): Promise<DemoMeta> {
  await tx
    .insert(demoMetaTable)
    .values({ epoch: 1, seededAt: now })
    .onConflictDoNothing()
  const meta = await demoMeta(tx)
  // The insert above made the row or found it
  if (!meta) throw new Error('demo_meta has no row after it was written')
  return meta
}

/** The database is not the demo's, so demo work must not touch it. */
export class NotDemoDatabaseError extends Error {
  override name = 'NotDemoDatabaseError'
  constructor() {
    super(
      'This database is not marked as the demo database. Run pnpm demo:seed on it first, in demo mode.'
    )
  }
}

/**
 * Records a reset: the epoch goes up by one and `resetAt` becomes
 * `now`. Call it last, in the transaction of the reset. Returns the
 * new record. Throws NotDemoDatabaseError, and changes nothing, in a
 * database that is not the demo's.
 */
export async function bumpDemoEpoch(
  tx: Executor,
  now: Date
): Promise<DemoMeta> {
  const [row] = await tx
    .update(demoMetaTable)
    .set({ epoch: sql`${demoMetaTable.epoch} + 1`, resetAt: now })
    .returning(columns)
  if (!row) throw new NotDemoDatabaseError()
  return row
}
