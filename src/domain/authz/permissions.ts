import { normalizeRoles, type Role } from './roles'

/**
 * What a person may do, as `area:thing:verb`. A route names the one
 * permission it needs, and the matrix below says which roles hold it.
 * Each feature adds its permissions here, so the whole access model is
 * in one file.
 *
 * Signing in is enough to read your own profile and manage your own
 * security settings, so those need no permission.
 */
export const PERMISSIONS = [
  /** Open the ops console. */
  'ops:console:access',
  /** See users and the roles they hold. */
  'ops:users:read',
  /** Change the roles a user holds. */
  'ops:roles:assign',
  /** See identity applications and the queue that waits for a reviewer. */
  'ops:kyc:read',
  /** Approve or reject an identity application that is in review. */
  'ops:kyc:decide',
  /** See screening holds: what was held, why, and what was decided. */
  'ops:holds:read',
  /** Release or reject a screening hold. */
  'ops:holds:decide',
] as const
export type Permission = (typeof PERMISSIONS)[number]

/** Permissions that change something. An auditor never holds one. */
export const WRITE_PERMISSIONS: readonly Permission[] = [
  'ops:roles:assign',
  'ops:kyc:decide',
  'ops:holds:decide',
]

/**
 * The matrix: every role and the permissions it holds. Pure data, so a
 * review of who can do what is a review of this object.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  ops_reviewer: [
    'ops:console:access',
    'ops:users:read',
    'ops:kyc:read',
    'ops:kyc:decide',
    'ops:holds:read',
    'ops:holds:decide',
  ],
  ops_admin: [
    'ops:console:access',
    'ops:users:read',
    'ops:roles:assign',
    'ops:kyc:read',
    'ops:kyc:decide',
    'ops:holds:read',
    'ops:holds:decide',
  ],
  auditor: [
    'ops:console:access',
    'ops:users:read',
    'ops:kyc:read',
    'ops:holds:read',
  ],
}

export function isPermission(value: unknown): value is Permission {
  return (
    typeof value === 'string' &&
    (PERMISSIONS as readonly string[]).includes(value)
  )
}

/** Every permission the given roles hold, in the order of PERMISSIONS. */
export function permissionsFor(roles: readonly Role[]): Permission[] {
  const held = new Set(
    normalizeRoles(roles).flatMap((role) => ROLE_PERMISSIONS[role])
  )
  return PERMISSIONS.filter((permission) => held.has(permission))
}

/** Whether any of the roles holds the permission. */
export function can(roles: readonly Role[], permission: Permission): boolean {
  return normalizeRoles(roles).some((role) =>
    ROLE_PERMISSIONS[role].includes(permission)
  )
}
