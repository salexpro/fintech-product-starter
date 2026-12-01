import 'server-only'

import { and, eq, inArray, sql } from 'drizzle-orm'

import { permissionsFor, type Permission } from '~domain/authz/permissions'
import { normalizeRoles, type Role } from '~domain/authz/roles'
import { openCustomer } from '~server/customers/customers'
import type { Executor, Tx } from '~server/db/client'
import { customers, userRoles } from '~server/db/schema'

/** The roles a user holds, in the order of ROLES. */
export async function rolesOf(db: Executor, userId: string): Promise<Role[]> {
  const rows = await db
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, userId))
  return normalizeRoles(rows.map((row) => row.role))
}

/** The roles of several users, by user id. A user without roles is absent. */
export async function rolesByUser(
  db: Executor,
  userIds: readonly string[]
): Promise<Map<string, Role[]>> {
  const byUser = new Map<string, Role[]>()
  if (userIds.length === 0) return byUser
  const rows = await db
    .select({ userId: userRoles.userId, role: userRoles.role })
    .from(userRoles)
    .where(inArray(userRoles.userId, [...userIds]))
  for (const { userId, role } of rows) {
    byUser.set(userId, [...(byUser.get(userId) ?? []), role])
  }
  for (const [userId, roles] of byUser) {
    byUser.set(userId, normalizeRoles(roles))
  }
  return byUser
}

/** What a user may do, worked out from their roles. */
export async function accessOf(
  db: Executor,
  userId: string
): Promise<{ roles: Role[]; permissions: Permission[] }> {
  const roles = await rolesOf(db, userId)
  return { roles, permissions: permissionsFor(roles) }
}

/**
 * Makes role changes happen one at a time, across all users. Take it
 * first in the transaction that changes roles, then read the roles the
 * decision depends on: the actor's own, and the target's.
 *
 * The permission of the actor is first checked before this transaction
 * starts. Without the lock and a second look, two admins who remove
 * each other's admin role at the same moment would both pass that check
 * and both commit, and nobody could assign roles any more. The lock
 * ends with the transaction, so it is safe behind a pooler.
 */
export async function lockRoleChanges(tx: Tx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('authz:roles', 0))`
  )
}

export interface RoleSetChange {
  before: Role[]
  after: Role[]
}

/**
 * Replaces the roles of a user. It locks the user's rows first, so two
 * changes to the same user happen one after the other and each sees the
 * result of the one before. Run it in the transaction that also writes
 * the audit row.
 *
 * A user who ends up with the customer role also gets a customer record
 * and its ledger account, in the same transaction. Taking the role away
 * leaves the record and its history in place, and waits for any money
 * write of that customer that is under way.
 */
export async function setRoles(
  tx: Tx,
  input: { userId: string; roles: readonly Role[]; grantedBy: string }
): Promise<RoleSetChange> {
  const current = await tx
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, input.userId))
    .for('update')
  const before = normalizeRoles(current.map((row) => row.role))
  const after = normalizeRoles(input.roles)

  const removed = before.filter((role) => !after.includes(role))
  const added = after.filter((role) => !before.includes(role))

  // A write that moves money checks the role while it holds the
  // customer row FOR SHARE (requireCapability). Taking the role away
  // locks that row FOR UPDATE before the role goes, so it waits for
  // every write that already passed its check, and a write that checks
  // after this sees the role gone.
  if (removed.includes('customer')) {
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.userId, input.userId))
      .for('update')
  }

  if (removed.length > 0) {
    await tx
      .delete(userRoles)
      .where(
        and(
          eq(userRoles.userId, input.userId),
          inArray(userRoles.role, removed)
        )
      )
  }
  if (added.length > 0) {
    await tx
      .insert(userRoles)
      .values(
        added.map((role) => ({
          userId: input.userId,
          role,
          grantedBy: input.grantedBy,
        }))
      )
      // Two first grants to one user can race past the lock, which
      // finds no rows to hold. The second insert then finds the role.
      .onConflictDoNothing()
  }

  // The customer record is opened here and not by the callers. The seed
  // and the assign-roles route both give roles through this function,
  // and so will anything added later, so no path can grant the role and
  // forget the record. It shares the grant's transaction: the role and
  // the record commit together or not at all.
  //
  // It runs whenever the user ends up with the role, not only when the
  // role is new. Opening is a no-op for a customer that exists, so a
  // seed run again, or a role given again, also repairs a record that
  // is missing.
  if (after.includes('customer')) await openCustomer(tx, input.userId)

  return { before, after }
}
