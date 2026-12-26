import 'server-only'

import { is, sql } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'

import { getUserProvisioner } from '~server/auth'
import type { UserProvisioner } from '~server/auth/adapter'
import { withTx, type Db, type Tx } from '~server/db/client'
import { isDeadlock, isLockTimeout } from '~server/db/errors'
import * as schema from '~server/db/schema'

import {
  assertPersonaAuthenticatorsReadable,
  type StoredSecretCheck,
} from './authenticator-key'
import {
  bumpDemoEpoch,
  demoMeta,
  markDemoDatabase,
  NotDemoDatabaseError,
  OtherPeopleInDatabaseError,
  othersInDatabase,
  type DemoMeta,
} from './meta'
import { demoMode } from './mode'
import {
  assertOnlyDemoPeople,
  strangersInDatabase,
  StrangersInDatabaseError,
} from './strangers'
import { hasDemoWorld, seedDemoWorld } from './world'

/**
 * The nightly reset of the demo: the database is emptied and the demo
 * world built again, so every visitor finds the same place, and nothing
 * a visitor did lasts longer than a day.
 *
 * It follows the rule of the demo database (meta.ts): it empties a
 * database only with demo mode on and with the `demo_meta` row there,
 * both checked in the transaction that does the work. On a database
 * that has no row yet and holds nobody but the personas, it writes the
 * row first, through markDemoDatabase and its own check, and then
 * builds the first world: that is how a new deployment sets itself up.
 * Everything it does is one transaction: on any failure the old world
 * stays as it was, whole. See docs/runbooks/demo-reset.md.
 */

/**
 * The tables a reset keeps, and why. Every other table of the schema
 * is emptied, so a table added later is emptied too unless it is named
 * here. A test fails for a table that is in the database and neither.
 */
export const KEPT_TABLES: Readonly<Record<string, string>> = {
  demo_meta:
    'The record that makes this database the demo. The reset reads it and moves its epoch on.',
  ledger_store:
    'Which database the ledger is in. The app writes it once, when it first starts.',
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
 * The bounds of every transaction of demo work. It holds every table
 * of the app locked while it builds the world, so nothing may let it
 * run on: a function that is frozen or killed without closing its
 * connection would otherwise leave every table locked until the
 * network noticed. All of them are set for the transaction alone,
 * never for the session, which a pooler hands on to others.
 *
 * - `lock`: how long it waits for another reset (the advisory lock). A
 *   reset takes seconds, so a longer wait means something is stuck. For
 *   all the tables together it waits as long (lockTables).
 * - `statement`: the longest any one statement may run.
 * - `idle`: how long the database waits for the next statement before
 *   it ends the transaction, as it does when the function was frozen.
 * - `transaction`: the longest the whole transaction may last, below a
 *   function's 60 seconds. Postgres 17 has it; an older server goes
 *   without, and the others still hold.
 *
 * In milliseconds, as Postgres reads a number without a unit.
 */
export const DEMO_TRANSACTION_LIMITS = {
  lock: 15_000,
  statement: 45_000,
  idle: 30_000,
  transaction: 50_000,
} as const

export type DemoTransactionLimits = Record<
  keyof typeof DEMO_TRANSACTION_LIMITS,
  number
>

/** Sets the bounds of demo work on `tx`, for this transaction alone. */
export async function boundDemoTransaction(
  tx: Tx,
  limits: DemoTransactionLimits = DEMO_TRANSACTION_LIMITS
): Promise<void> {
  await tx.execute(sql`
    SELECT set_config('lock_timeout', ${String(limits.lock)}, true),
           set_config('statement_timeout', ${String(limits.statement)}, true),
           set_config('idle_in_transaction_session_timeout', ${String(limits.idle)}, true),
           (SELECT set_config('transaction_timeout', ${String(limits.transaction)}, true)
              FROM pg_settings
             WHERE name = 'transaction_timeout')
  `)
}

/** Another reset holds the lock, and did not let go in time. */
export class DemoResetBusyError extends Error {
  override name = 'DemoResetBusyError'
  constructor(options?: ErrorOptions) {
    super(
      'Another reset of the demo is running. Try again in a minute.',
      options
    )
  }
}

/**
 * Bounds the transaction, then takes the demo's lock. Throws
 * DemoResetBusyError when another reset holds it past the lock's bound.
 */
async function startDemoWork(
  tx: Tx,
  limits: DemoTransactionLimits = DEMO_TRANSACTION_LIMITS
): Promise<void> {
  await boundDemoTransaction(tx, limits)
  try {
    await lockDemo(tx)
  } catch (error) {
    if (isLockTimeout(error)) throw new DemoResetBusyError({ cause: error })
    throw error
  }
}

/**
 * The tables a reset empties, in the order it locks them: the one in which
 * the app takes them. Then the next request waits with nothing in its hands,
 * and one that is under way finds free what it still needs, and ends.
 */
export function tablesToLock(): string[] {
  const first = [
    // Where a look of the watch begins, a write with its key, and a step of
    // background work
    'alert_watch',
    'idempotency_records',
    'outbox_events',
    // A sign-in is one statement here, which looks at auth_user after it
    'auth_session',
    'auth_two_factor',
    // Where a new customer begins
    'auth_user',
  ]
  // What is written at the end, or on a second connection while a request
  // holds its first
  const last = [
    'audit_log',
    'auth_passkey_challenge',
    'demo_journeys',
    'mock_provider_records',
  ]
  const others = tablesToEmpty().filter(
    (name) => !first.includes(name) && !last.includes(name)
  )
  return [...first, ...others, ...last]
}

/** How long one try waits for a table, and the pause between two. */
const TABLES_TRY_MS = 500
const TABLES_PAUSE_MS = 100

/**
 * Locks every table the reset empties, so that nobody reads or writes one
 * until it is over.
 *
 * It waits a moment for each, and when that is not enough it lets go of all
 * it has and tries again. A request can take the tables in another order, or
 * hold one and ask for another on a second connection, which the database
 * does not know to belong together. A reset that held on would then wait for
 * the request, and the request for the reset, until the reset gave up for the
 * night. Between two tries the request gets what it asked for, and ends. A
 * try is shorter than the second after which Postgres looks for such a circle
 * and ends one of the two.
 *
 * For the first table it waits with all the time that is left. Every write
 * with a key has that one from its first statement to its end, also while it
 * stands in line for a customer, so on a busy night half a second would never
 * do. Nothing is held yet: whoever has it ends, and whoever comes later stands
 * in line behind.
 */
async function lockTables(
  tx: Tx,
  { lock }: DemoTransactionLimits = DEMO_TRANSACTION_LIMITS
): Promise<void> {
  const started = performance.now()
  const left = () => lock - (performance.now() - started)
  for (;;) {
    try {
      // What a savepoint locked is free again once it is rolled back
      return await tx.transaction(async (savepoint) => {
        const wait = (ms: number) =>
          savepoint.execute(
            sql`SELECT set_config('lock_timeout', ${String(Math.ceil(ms))}, true)`
          )
        const take = (tables: readonly string[]) =>
          savepoint.execute(
            sql`LOCK TABLE ${namesOf(tables)} IN ACCESS EXCLUSIVE MODE`
          )
        await wait(Math.max(TABLES_TRY_MS, left()))
        await take(['idempotency_records'])
        await wait(TABLES_TRY_MS)
        await take(tablesToLock())
        await wait(lock)
      })
    } catch (error) {
      const isInUse = isLockTimeout(error) || isDeadlock(error)
      if (left() <= 0 || !isInUse) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, TABLES_PAUSE_MS))
  }
}

const namesOf = (tables: readonly string[]) =>
  sql.join(
    tables.map((name) => sql.identifier(name)),
    sql`, `
  )

/**
 * Builds the world, and then sets the limits of this transaction again: the
 * watch runs in it, and leaves tighter ones behind (limitTx).
 */
async function buildWorld(
  tx: Tx,
  input: Parameters<typeof seedDemoWorld>[1] & {
    limits?: DemoTransactionLimits
  }
): Promise<void> {
  const { limits, ...world } = input
  await seedDemoWorld(tx, world)
  await boundDemoTransaction(tx, limits)
}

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
   * The route passes 6 hours, so a second call on the same night
   * changes nothing. Left out, the reset always runs.
   */
  unlessBuiltWithinMs?: number
  /** Creates the personas. The app's identity provider by default. */
  provision?: UserProvisioner
  /**
   * Reads a stored authenticator secret with the key the personas are
   * written with. The app's identity provider's by default.
   */
  secretCheck?: StoredSecretCheck
  /**
   * Whether to refuse, changing nothing, when the database holds the
   * personas' authenticators and the key cannot read them
   * (AuthenticatorKeyMismatchError). True by default, which is what a
   * script needs: it may have been started with another AUTH_SECRET
   * than the deployment's. The route passes false. It runs with the
   * deployment's own secret, the one sign-in reads, so writing the
   * secrets again with it repairs what such a script broke.
   */
  checkAuthenticators?: boolean
  /** The bounds of its transaction. DEMO_TRANSACTION_LIMITS by default. */
  limits?: DemoTransactionLimits
}

export type DemoResetResult =
  | {
      /**
       * `reset`: the world was emptied and built again. `built`: the
       * database was not the demo's yet, held nobody but the personas,
       * and was marked and given its first world.
       */
      status: 'reset' | 'built'
      /** The record after the work: the epoch, `seededAt` and `resetAt`. */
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
 *    (DemoModeOffError), and unless the key can read the personas'
 *    authenticators (AuthenticatorKeyMismatchError, see
 *    checkAuthenticators);
 * 2. on a database that is not marked as the demo's yet, the first
 *    build: refuse, changing nothing, when it holds anyone who is not a
 *    persona (OtherPeopleInDatabaseError); otherwise mark it
 *    (markDemoDatabase, which checks again under its own lock) and go
 *    on to build its world, with the status `built`. So a new
 *    deployment sets up its own database, with no secret leaving it;
 * 3. on a marked one, skip when the world is fresh enough
 *    (unlessBuiltWithinMs), and refuse, changing nothing, when it holds
 *    anyone the demo did not make (StrangersInDatabaseError);
 * 4. lock every table but the kept ones (KEPT_TABLES), look at the people
 *    again, and empty them: sessions and temporary visitors go with
 *    everything else;
 * 5. put the reference data, the personas and the world back
 *    (src/server/demo/world);
 * 6. move the epoch on and set `reset_at` to `now`, after a reset.
 *
 * A failure at any step rolls all of it back. The transaction is
 * bounded (DEMO_TRANSACTION_LIMITS), and a reset that waits too long
 * for another one throws DemoResetBusyError.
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
    // A second reset waits here for the first, within the lock's bound
    await startDemoWork(tx, options.limits)
    // Checked under the lock, so a reset that waited for another one
    // sees what that one did
    const meta = await demoMeta(tx)
    if (meta) {
      const last = builtAt(meta)
      if (
        options.unlessBuiltWithinMs !== undefined &&
        now.getTime() - last.getTime() < options.unlessBuiltWithinMs
      ) {
        return { status: 'skipped' as const, meta, builtAt: last }
      }
      // A database that is the demo's holds nobody the demo did not make:
      // a former demo database that now serves people is left alone, and
      // none of its tables is locked
      const strangers = await strangersInDatabase(tx)
      if (strangers.length > 0) throw new StrangersInDatabaseError(strangers)
    } else {
      // The first build. Nothing is written to a database that served
      // anyone but the personas
      const others = await othersInDatabase(tx)
      if (others.length > 0) throw new OtherPeopleInDatabaseError(others)
    }
    if (options.checkAuthenticators ?? true) {
      await assertPersonaAuthenticatorsReadable(tx, options.secretCheck)
    }

    await lockTables(tx, options.limits)
    // Asked again, now that nobody can be added
    if (meta) await assertOnlyDemoPeople(tx)
    // Marked first: from here on the database is the demo's, and emptying
    // it is demo work
    const marked = meta ?? (await markDemoDatabase(tx, now))
    await tx.execute(sql`TRUNCATE TABLE ${namesOf(tablesToEmpty())}`)
    await buildWorld(tx, { now, provision, limits: options.limits })
    return meta
      ? { status: 'reset' as const, meta: await bumpDemoEpoch(tx, now) }
      : { status: 'built' as const, meta: marked }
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
  options: Pick<DemoResetOptions, 'provision' | 'limits'> = {}
): Promise<'built' | 'present'> {
  if (!demoMode()) throw new DemoModeOffError()
  const provision = options.provision ?? getUserProvisioner()
  return withTx(db, async (tx) => {
    await startDemoWork(tx, options.limits)
    if (!(await demoMeta(tx))) throw new NotDemoDatabaseError()
    await assertOnlyDemoPeople(tx)
    if (await hasDemoWorld(tx)) return 'present'
    await buildWorld(tx, { now, provision, limits: options.limits })
    return 'built'
  })
}
