import 'server-only'

import { inArray } from 'drizzle-orm'

import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import { businessNamesOf } from '~server/customers/legal-name'
import type { Executor } from '~server/db/client'
import { customers } from '~server/db/schema'

/**
 * The users with these ids, by id, for a screen that names the people
 * on it. One call for all of them (users.findMany), never one per id: a
 * page of 100 rows would be 100 queries on one connection, or 100
 * requests to a sign-in provider. An empty id is skipped, and an id the
 * provider does not know, such as `system`, maps to null.
 */
export async function usersById(
  db: Executor,
  auth: AuthAdapter,
  ids: readonly (string | null | undefined)[]
): Promise<Map<string, AuthUser | null>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  const users = unique.length > 0 ? await auth.users.findMany(db, unique) : []
  const byId = new Map(users.map((user) => [user.id, user]))
  return new Map(unique.map((id) => [id, byId.get(id) ?? null]))
}

/**
 * What each of these customers is called, for a list that says whose
 * record each row is: the approved legal name of a business, or the name
 * a person signs in with. Null where there is none.
 *
 * A name is personal data. Ask for it only where the permission of the
 * list already opens the page of a record, which names its customer. The
 * rows themselves leave out the reader's own (notOwnedBy). It takes a
 * fixed number of queries, however many rows there are.
 */
export async function customerNames(
  db: Executor,
  auth: AuthAdapter,
  customerIds: readonly (string | null)[]
): Promise<(customerId: string | null) => string | null> {
  const ids = [...new Set(customerIds.filter((id) => id !== null))]
  const rows =
    ids.length > 0
      ? await db
          .select({
            id: customers.id,
            userId: customers.userId,
            kind: customers.kind,
          })
          .from(customers)
          .where(inArray(customers.id, ids))
      : []
  const users = await usersById(
    db,
    auth,
    rows.map((row) => row.userId)
  )
  const businesses = await businessNamesOf(
    db,
    rows.filter((row) => row.kind === 'business').map((row) => row.id)
  )
  const names = new Map(
    rows.map((row) => [
      row.id,
      businesses.get(row.id) ?? users.get(row.userId)?.name ?? null,
    ])
  )
  return (customerId) =>
    customerId === null ? null : (names.get(customerId) ?? null)
}
