import { normalizeRoles, type Role } from './roles'

export const ROLE_CHANGE_ERROR_CODES = {
  own_admin_role: 'ROLE_CHANGE_OWN_ADMIN',
} as const

export type RoleChangeErrorCode =
  (typeof ROLE_CHANGE_ERROR_CODES)[keyof typeof ROLE_CHANGE_ERROR_CODES]

export interface RoleChange {
  /** Who is making the change. */
  actorId: string
  /** Whose roles change. */
  targetId: string
  current: readonly Role[]
  next: readonly Role[]
}

export type RoleChangeDecision =
  | { allowed: true; added: Role[]; removed: Role[] }
  | { allowed: false; code: RoleChangeErrorCode; reason: string }

/**
 * Whether a role change may go ahead, and what it adds and removes.
 *
 * One rule on top of the permission check: an admin cannot remove their
 * own admin role. Another admin has to do it.
 *
 * Together with the route, which lets one role change run at a time and
 * checks the actor again inside its transaction, this keeps at least one
 * admin: every change is made by someone who is an admin at that moment
 * and who stays one afterwards.
 */
export function decideRoleChange(change: RoleChange): RoleChangeDecision {
  const current = normalizeRoles(change.current)
  const next = normalizeRoles(change.next)

  if (
    change.actorId === change.targetId &&
    current.includes('ops_admin') &&
    !next.includes('ops_admin')
  ) {
    return {
      allowed: false,
      code: ROLE_CHANGE_ERROR_CODES.own_admin_role,
      reason: 'You cannot remove your own admin role. Ask another admin.',
    }
  }

  return {
    allowed: true,
    added: next.filter((role) => !current.includes(role)),
    removed: current.filter((role) => !next.includes(role)),
  }
}
