import 'server-only'

import { and, notInArray, sql, type Column } from 'drizzle-orm'

import { PERSONAS } from '~domain/demo/personas'
import type { Executor } from '~server/db/client'
import { authUser, customers, userRoles } from '~server/db/schema'

import { WORLD_CUSTOMERS } from './world/cast'

/**
 * The people a demo database may hold: the ones the demo makes itself.
 * Anyone else means the database serves something other than the demo,
 * and demo work that empties it must not run.
 *
 * - the five personas;
 * - the made-up customers of the world (src/server/demo/world/cast.ts),
 *   whose ids are fixed;
 * - the visitors who started as new customers, whose ids follow
 *   VISITOR_ID_PATTERN (src/server/demo/visitor.ts).
 *
 * A database once marked as the demo's stays marked. Without this check
 * a stray DEMO_MODE=on on a former demo database, reused for a real
 * product, would let the nightly reset empty it.
 */

/** The ids of the visitors who start as new customers. */
export const VISITOR_ID_PATTERN = /^visitor_[0-9a-f]{16}$/

/** The ids of everyone the demo makes, but its visitors. */
export const DEMO_MADE_IDS: readonly string[] = [
  ...PERSONAS.map((persona) => persona.id),
  ...WORLD_CUSTOMERS.map((customer) => customer.id),
]

/** Whether a user id is one of the people the demo makes. */
export function isDemoMadeId(userId: string): boolean {
  return DEMO_MADE_IDS.includes(userId) || VISITOR_ID_PATTERN.test(userId)
}

const strangerIn = (column: Column) =>
  and(
    notInArray(column, [...DEMO_MADE_IDS]),
    sql`${column} !~ ${VISITOR_ID_PATTERN.source}`
  )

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
 * Throws StrangersInDatabaseError when the database holds someone the
 * demo did not make. The three tables are locked against writes (SHARE)
 * from the check to the end of the transaction, so nobody is added
 * between the check and the work that follows it.
 */
export async function assertOnlyDemoPeople(tx: Executor): Promise<void> {
  await tx.execute(
    sql`LOCK TABLE ${authUser}, ${customers}, ${userRoles} IN SHARE MODE`
  )
  const tables = await strangersInDatabase(tx)
  if (tables.length > 0) throw new StrangersInDatabaseError(tables)
}
