import 'server-only'

import { and, eq, lt, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import type { Executor } from '~server/db/client'
import { authSession, authUser } from '~server/db/schema'

import type { AuthSession } from '../adapter'

/** Holds a person as they are until the transaction ends. */
export async function lockUser(tx: Executor, userId: string): Promise<void> {
  await tx
    .select({ id: authUser.id })
    .from(authUser)
    .where(eq(authUser.id, userId))
    .for('update')
}

/**
 * Holds the person of a session, and says whether the session is still
 * there.
 *
 * A route reads the session before the body, which can take minutes to come,
 * and then it may wait for this lock. A recovery that ran meanwhile has ended
 * the session. What the request was about to write must not come after it: an
 * authenticator app, a passkey or backup codes let somebody in long after
 * the session they were made in.
 */
export async function lockSession(
  tx: Executor,
  session: AuthSession
): Promise<boolean> {
  await lockUser(tx, session.user.id)
  // In a statement of its own, to see what was done while the lock waited
  const rows = await tx
    .select({ id: authSession.id })
    .from(authSession)
    .where(eq(authSession.id, session.id))
  return rows.length > 0
}

/**
 * The condition "this person has signed in since then", for a query of the
 * app that has both in a row. Where there is a second factor, a session takes
 * a code of the app, a backup code or a passkey. One that has ended again is
 * not seen.
 *
 * The password alone makes one too: Better Auth writes it and takes it away
 * some milliseconds later, before it asks for the code. Whoever would end
 * something for good leaves out what began after `before`, a moment ago.
 */
export const hasSignedInSince = (
  userId: AnyPgColumn,
  since: AnyPgColumn,
  before?: Date
): SQL<boolean> =>
  sql<boolean>`exists (select from ${authSession}
    where ${and(
      sql`${authSession.userId} = ${userId}`,
      sql`${authSession.createdAt} >= ${since}`,
      before && lt(authSession.createdAt, before)
    )})`
