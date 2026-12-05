import 'server-only'

import { notInArray, sql } from 'drizzle-orm'

import { PERSONAS } from '~domain/demo/personas'
import type { Executor } from '~server/db/client'
import {
  authUser,
  customers,
  demoMetaTable,
  userRoles,
} from '~server/db/schema'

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
 * by a first build only, in demo mode: the reset route's on a new
 * deployment, or `pnpm demo:seed` on a database on this machine. So a
 * database becomes the demo's only on purpose. `pnpm db:seed` never
 * writes it. Check both inside the transaction that does the work,
 * and do nothing when either is missing.
 *
 * The row is written only to a database that holds nobody but the
 * demo personas (markDemoDatabase checks it under a lock). Once
 * written it stays, so a marked database could later serve real people
 * with the row still there. Every reset and seed therefore checks too
 * that the database holds only the people the demo makes, and leaves
 * it alone otherwise (assertOnlyDemoPeople, src/server/demo/strangers.ts).
 */

/** What `demo_meta` says about this database. */
export interface DemoMeta {
  /** 1 when the database was set up, and one more after each reset. */
  epoch: number
  /** When the first build set this database up. */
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

const PERSONA_IDS = PERSONAS.map((persona) => persona.id)

/**
 * The tables that hold someone who is not a demo persona, among the
 * three that say who the people of a database are: `auth_user`, and
 * `customers` and `user_roles`, whose `user_id` has no foreign key on
 * purpose. With a hosted identity provider, the users live elsewhere
 * and `auth_user` is empty, so all three are read. Empty when the
 * database holds the personas and nobody else, or nobody at all.
 */
export async function othersInDatabase(db: Executor): Promise<string[]> {
  const holdsOthers = {
    auth_user: () =>
      db
        .select({ id: authUser.id })
        .from(authUser)
        .where(notInArray(authUser.id, PERSONA_IDS))
        .limit(1),
    customers: () =>
      db
        .select({ id: customers.userId })
        .from(customers)
        .where(notInArray(customers.userId, PERSONA_IDS))
        .limit(1),
    user_roles: () =>
      db
        .select({ id: userRoles.userId })
        .from(userRoles)
        .where(notInArray(userRoles.userId, PERSONA_IDS))
        .limit(1),
  }
  const tables: string[] = []
  for (const [table, read] of Object.entries(holdsOthers)) {
    if ((await read()).length > 0) tables.push(table)
  }
  return tables
}

/**
 * The database holds people who are not demo personas, so it must not
 * become the demo's: the nightly reset would empty it.
 */
export class OtherPeopleInDatabaseError extends Error {
  override name = 'OtherPeopleInDatabaseError'
  constructor(
    /** The tables that hold them, as othersInDatabase names them. */
    readonly tables: readonly string[]
  ) {
    super(
      `This database holds people who are not demo personas, in ${tables.join(', ')}. Only a database with nobody but the demo personas can become the demo's, because the nightly reset empties it. Use a new, empty database for the demo.`
    )
  }
}

/**
 * Makes this database the demo's: writes its record with epoch 1, if
 * there is none yet. Returns the record. A first build calls it: the
 * reset's on a database that is not marked yet, and `pnpm demo:seed`.
 *
 * A database that has a record keeps it as it is, whoever it holds:
 * the demo world adds people after the mark. A database without one is
 * marked only when it holds nobody but the personas. Otherwise this
 * throws OtherPeopleInDatabaseError and writes nothing. The three
 * tables of people are locked against writes (SHARE) from the check
 * until the transaction ends, so nobody can be added in between. Run
 * outside a transaction, it opens one of its own.
 */
export async function markDemoDatabase(
  tx: Executor,
  now: Date
): Promise<DemoMeta> {
  return tx.transaction(async (inner) => {
    const marked = await demoMeta(inner)
    if (marked) return marked

    await inner.execute(
      sql`LOCK TABLE ${authUser}, ${customers}, ${userRoles} IN SHARE MODE`
    )
    const others = await othersInDatabase(inner)
    if (others.length > 0) throw new OtherPeopleInDatabaseError(others)

    await inner
      .insert(demoMetaTable)
      .values({ epoch: 1, seededAt: now })
      .onConflictDoNothing()
    const meta = await demoMeta(inner)
    // The insert above made the row, or another run made it first
    if (!meta) throw new Error('demo_meta has no row after it was written')
    return meta
  })
}

/** The database is not the demo's, so demo work must not touch it. */
export class NotDemoDatabaseError extends Error {
  override name = 'NotDemoDatabaseError'
  constructor() {
    super(
      'This database is not marked as the demo database. Set it up with a first build in demo mode: the reset route on a deployment, or pnpm demo:seed on a database on this machine.'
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
