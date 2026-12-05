import 'server-only'

import { sql, type Column } from 'drizzle-orm'

import { API_ERROR_CODES } from '~lib/api/problem'
import type { Executor } from '~server/db/client'
import { authUser, customers, userRoles } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'

/**
 * The people a demo database may hold: the ones the demo makes itself.
 * Anyone else means the database serves something other than the demo,
 * and demo work that empties it must not run.
 *
 * The demo gives each kind of person it makes an id in a namespace of
 * its own, and they are matched by that, not by a list: a later change
 * that renames a persona or a customer of the world must not make every
 * reset refuse the database the earlier code built.
 *
 * - the personas: `persona_` and words, as persona_jordan_lee
 *   (src/domain/demo/personas.ts);
 * - the made-up customers of the world: `world_` and words, as
 *   world_noor_haddad (src/server/demo/world/cast.ts);
 * - the visitors who started as new customers: `visitor_` and 16 hex
 *   digits (src/server/demo/visitor.ts).
 *
 * No id anyone else gets can fall in them. Better Auth makes 32 letters
 * and digits with no underscore, and every pattern here holds one. A
 * hosted provider's ids start with its own prefix, none of these.
 *
 * A database once marked as the demo's stays marked. Without this check
 * a stray DEMO_MODE=on on a former demo database, reused for a real
 * product, would let the nightly reset empty it.
 */

/** The ids of the visitors who start as new customers. */
export const VISITOR_ID_PATTERN = /^visitor_[0-9a-f]{16}$/

/** The ids of the personas. */
export const PERSONA_ID_PATTERN = /^persona_[a-z]+(_[a-z]+)*$/

/** The ids of the made-up customers of the world. */
export const WORLD_CUSTOMER_ID_PATTERN = /^world_[a-z]+(_[a-z]+)*$/

const DEMO_ID_PATTERNS = [
  PERSONA_ID_PATTERN,
  WORLD_CUSTOMER_ID_PATTERN,
  VISITOR_ID_PATTERN,
] as const

/** Whether a user id is one of the people the demo makes. */
export function isDemoMadeId(userId: string): boolean {
  return DEMO_ID_PATTERNS.some((pattern) => pattern.test(userId))
}

/** The three patterns as one, for Postgres, which reads the same syntax. */
const DEMO_ID_SQL_PATTERN = DEMO_ID_PATTERNS.map(
  (pattern) => `(${pattern.source})`
).join('|')

const strangerIn = (column: Column) => sql`${column} !~ ${DEMO_ID_SQL_PATTERN}`

/**
 * The tables, among `auth_user`, `customers` and `user_roles`, that hold
 * someone the demo did not make. Empty for a database of the demo.
 */
export async function strangersInDatabase(db: Executor): Promise<string[]> {
  const reads = {
    auth_user: () =>
      db
        .select({ id: authUser.id })
        .from(authUser)
        .where(strangerIn(authUser.id))
        .limit(1),
    customers: () =>
      db
        .select({ id: customers.userId })
        .from(customers)
        .where(strangerIn(customers.userId))
        .limit(1),
    user_roles: () =>
      db
        .select({ id: userRoles.userId })
        .from(userRoles)
        .where(strangerIn(userRoles.userId))
        .limit(1),
  }
  const tables: string[] = []
  for (const [table, read] of Object.entries(reads)) {
    if ((await read()).length > 0) tables.push(table)
  }
  return tables
}

/**
 * The database holds people the demo did not make, so demo work that
 * empties or writes it must not run, whatever its `demo_meta` row says.
 */
export class StrangersInDatabaseError extends Error {
  override name = 'StrangersInDatabaseError'
  constructor(
    /** The tables that hold them, as strangersInDatabase names them. */
    readonly tables: readonly string[]
  ) {
    super(
      `This database holds people the demo did not make, in ${tables.join(', ')}, so the demo leaves it as it is. A demo database holds only the demo people, the customers of its world and its visitors. If this database once was the demo's and now serves something else, delete its demo_meta row and turn demo mode off.`
    )
  }
}

/**
 * Locks the three tables of people against writes (SHARE) until the
 * transaction ends, so a check of whom they hold stays true for the work
 * that follows it in the same transaction.
 */
export async function lockThePeople(tx: Executor): Promise<void> {
  await tx.execute(
    sql`LOCK TABLE ${authUser}, ${customers}, ${userRoles} IN SHARE MODE`
  )
}

/**
 * Throws StrangersInDatabaseError when the database holds someone the
 * demo did not make. The three tables are locked against writes (SHARE)
 * from the check to the end of the transaction, so nobody is added
 * between the check and the work that follows it.
 */
export async function assertOnlyDemoPeople(tx: Executor): Promise<void> {
  await lockThePeople(tx)
  const tables = await strangersInDatabase(tx)
  if (tables.length > 0) throw new StrangersInDatabaseError(tables)
}

/**
 * For the demo's routes that sign someone in or add someone: answers as
 * the reset does, 409 DEMO_DATABASE_NOT_MARKED with the tables, when the
 * database holds anyone the demo did not make. A stray DEMO_MODE=on on a
 * former demo database then adds nobody and signs nobody in.
 */
export async function refuseStrangers(db: Executor): Promise<void> {
  const tables = await strangersInDatabase(db)
  if (tables.length === 0) return
  throw new ApiProblem({
    status: 409,
    code: API_ERROR_CODES.demo_database_not_marked,
    detail: new StrangersInDatabaseError(tables).message,
  })
}
