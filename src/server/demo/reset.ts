import 'server-only'

import { is, sql } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'

import { getUserProvisioner } from '~server/auth'
import type { UserProvisioner } from '~server/auth/adapter'
import { withTx, type Db, type Tx } from '~server/db/client'
import * as schema from '~server/db/schema'

import {
  bumpDemoEpoch,
  demoMeta,
  NotDemoDatabaseError,
  type DemoMeta,
} from './meta'
import { demoMode } from './mode'
import { hasDemoWorld, seedDemoWorld } from './world'

/**
 * The nightly reset of the demo: the database is emptied and the demo
 * world built again, so every visitor finds the same place, and nothing
 * a visitor did lasts longer than a day.
 *
 * It follows the rule of the demo database (meta.ts): it runs only with
 * demo mode on and on a database that has its `demo_meta` row, and it
 * checks both again in the transaction that does the work. Everything
 * it does is one transaction: on any failure the old world stays as it
 * was, whole. See docs/runbooks/demo-reset.md.
 */

/**
 * The tables a reset keeps, and why. Every other table of the schema
 * is emptied, so a table added later is emptied too unless it is named
 * here. A test fails for a table that is in the database and neither.
 */
export const KEPT_TABLES: Readonly<Record<string, string>> = {
  demo_meta:
    'The record that makes this database the demo. The reset reads it and moves its epoch on.',
  rate_limit_buckets:
    'Counts of what each caller may still do. A reset must not hand anyone a fresh allowance, the reset route included.',
  auth_rate_limit:
    'The sign-in provider keeps its own counts of attempts, for the same reason.',
}

/** The name of every table the schema declares, sorted. */
export function schemaTables(): string[] {
  return (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => getTableConfig(table).name)
    .sort()
}

/** The tables a reset empties: all of the schema's but the kept ones. */
export function tablesToEmpty(): string[] {
  return schemaTables().filter((name) => !Object.hasOwn(KEPT_TABLES, name))
}

/** A name any two resets agree on, for the lock that keeps them apart. */
const RESET_LOCK = 'demo:reset'

/**
 * Takes the lock that lets one piece of demo work change the database
 * at a time: the reset, and the first build by `pnpm demo:seed`. A
 * second one waits until the first has committed or rolled back. It is
 * held until the end of the transaction, so it works behind a pooler.
 */
export async function lockDemo(tx: Tx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${RESET_LOCK}, 0))`
  )
}

/**
 * How long the reset waits for a table that a request is using before
 * it gives up. Requests are short, so a lock held longer than this
 * belongs to something stuck, and waiting on would only hold up every
 * request that arrives behind the reset.
 */
const LOCK_TIMEOUT = '15s'

/** Demo mode is off, so demo work must not touch this database. */
export class DemoModeOffError extends Error {
  override name = 'DemoModeOffError'
  constructor() {
    super(
      'Demo mode is off. The demo reset empties the database, and runs only with DEMO_MODE=on on the demo database.'
    )
  }
}

export interface DemoResetOptions {
  /**
   * Skip the reset when the world was built less than this long ago:
   * by the last reset, or by `pnpm demo:seed` when there has been none.
   * The route passes 20 hours, so a second call on the same night
   * changes nothing. Left out, the reset always runs.
   */
  unlessBuiltWithinMs?: number
  /** Creates the personas. The app's identity provider by default. */
  provision?: UserProvisioner
}

export type DemoResetResult =
  | {
      status: 'reset'
      /** The record after the reset: the new epoch and `resetAt`. */
      meta: DemoMeta
      /** How long the work took, lock waits included. */
      durationMs: number
    }
  | {
      status: 'skipped'
      /** The record as it is: when the world was last built. */
      meta: DemoMeta
      /** When the world was last built. */
      builtAt: Date
    }

/** When the world in a demo database was last built. */
export const builtAt = (meta: DemoMeta): Date => meta.resetAt ?? meta.seededAt

/**
 * Empties the demo database and builds the demo world again, as of
 * `now`. In one transaction, under a lock that makes two resets run one
 * after the other:
 *
 * 1. refuse, changing nothing, unless demo mode is on
 *    (DemoModeOffError) and the database has its demo_meta row
 *    (NotDemoDatabaseError);
 * 2. skip when the world is fresh enough (unlessBuiltWithinMs);
 * 3. empty every table but the kept ones (KEPT_TABLES): sessions and
 *    temporary visitors go with everything else;
 * 4. put the reference data, the personas and the world back
 *    (src/server/demo/world);
 * 5. move the epoch on and set `reset_at` to `now`.
 *
 * A failure at any step rolls all of it back.
 */
export async function resetDemo(
  db: Db,
  now: Date,
  options: DemoResetOptions = {}
): Promise<DemoResetResult> {
  // Before anything touches the database
  if (!demoMode()) throw new DemoModeOffError()
  const provision = options.provision ?? getUserProvisioner()
  const started = performance.now()

  const outcome = await withTx(db, async (tx) => {
    // A second reset waits here for the first, however long it takes
    await lockDemo(tx)
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`
    )
    // Checked under the lock, so a reset that waited for another one
    // sees what that one did
    const meta = await demoMeta(tx)
    if (!meta) throw new NotDemoDatabaseError()
    const last = builtAt(meta)
    if (
      options.unlessBuiltWithinMs !== undefined &&
      now.getTime() - last.getTime() < options.unlessBuiltWithinMs
    ) {
      return { status: 'skipped' as const, meta, builtAt: last }
    }

    const tables = tablesToEmpty()
    await tx.execute(
      sql`TRUNCATE TABLE ${sql.join(
        tables.map((name) => sql.identifier(name)),
        sql`, `
      )}`
    )
    await seedDemoWorld(tx, { now, provision })
    return { status: 'reset' as const, meta: await bumpDemoEpoch(tx, now) }
  })
  // Measured after the commit, which runs the ledger's deferred checks
  return outcome.status === 'skipped'
    ? outcome
    : { ...outcome, durationMs: Math.round(performance.now() - started) }
}

/**
 * Builds the demo world on a marked demo database that does not have
 * one yet, as of `now`: what `pnpm demo:seed` does after it has marked
 * the database. A database that has the world already is left as it
 * is: `pnpm demo:reset` builds it again. One transaction, under the
 * reset's lock, with the same refusals as the reset.
 */
export async function buildMissingWorld(
  db: Db,
  now: Date,
  options: Pick<DemoResetOptions, 'provision'> = {}
): Promise<'built' | 'present'> {
  if (!demoMode()) throw new DemoModeOffError()
  const provision = options.provision ?? getUserProvisioner()
  return withTx(db, async (tx) => {
    await lockDemo(tx)
    if (!(await demoMeta(tx))) throw new NotDemoDatabaseError()
    if (await hasDemoWorld(tx)) return 'present'
    await seedDemoWorld(tx, { now, provision })
    return 'built'
  })
}
