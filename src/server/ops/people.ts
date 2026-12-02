import 'server-only'

import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'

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
