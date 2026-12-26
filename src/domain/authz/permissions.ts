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
  /** Find a customer, and see their page: who they are and what they have. */
  'ops:customers:read',
  /** Freeze an account, so that nothing leaves it. */
  'ops:customers:freeze',
  /** Ask to let a frozen account go on. Somebody else approves it. */
  'ops:customers:unfreeze',
  /**
   * Ask to take the second factor of a customer away, who has lost all of
   * it. Somebody else approves it.
   */
  'ops:second-factor:remove',
  /** See identity applications and the queue that waits for a reviewer. */
  'ops:kyc:read',
  /** Approve or reject an identity application that is in review. */
  'ops:kyc:decide',
  /** See business applications: the company, its people and the findings. */
  'ops:kyb:read',
  /** Approve a business application, ask for a change or reject it. */
  'ops:kyb:decide',
  /** See screening holds: what was held, why, and what was decided. */
  'ops:holds:read',
  /** Release or reject a screening hold. */
  'ops:holds:decide',
  /** See Travel Rule records: the facts and the reasons, without names. */
  'ops:travel-rule:read',
  /** Decide a Travel Rule record in review, and read the names in it. */
  'ops:travel-rule:decide',
  /** See deposits and withdrawals, and the ones that wait for a person. */
  'ops:transfers:read',
  /** Move a parked transfer on, or end it. Each one moves or returns money. */
  'ops:transfers:resolve',
  /** See share orders, their fills, and conversions. */
  'ops:orders:read',
  /** End an order at the broker, which releases what it locked. */
  'ops:orders:resolve',
  /** See bank statements, the day's proof and the breaks. */
  'ops:recon:read',
  /** End a break with a reason. It posts nothing. */
  'ops:recon:resolve',
  /** See the requests that wait for a second person, and how they ended. */
  'ops:approvals:read',
  /** Approve or decline what another person asked for. */
  'ops:approvals:decide',
  /** See how much a customer may move, and how far that is used. */
  'ops:limits:read',
  /** Put a customer on another level of limits. */
  'ops:limits:change',
  /** See the outbox: what is waiting, what failed, what died. */
  'ops:outbox:read',
  /** Requeue a dead event, and turn the outbox switches on and off. */
  'ops:outbox:manage',
  /** See ledger journals and their entries. */
  'ops:ledger:read',
  /** See the audit log. */
  'ops:audit:read',
  /** See what is wrong with the platform, and who is on it. */
  'ops:alerts:read',
  /** Take an alert: say who is on it. It ends nothing. */
  'ops:alerts:take',
  /** See API keys, webhook endpoints and their deliveries. Never a secret. */
  'ops:integrations:read',
  /** Make, rotate and revoke keys, and set up where webhooks go. */
  'ops:integrations:manage',
] as const
export type Permission = (typeof PERMISSIONS)[number]

/** Permissions that change something. An auditor never holds one. */
export const WRITE_PERMISSIONS: readonly Permission[] = [
  'ops:roles:assign',
  'ops:customers:freeze',
  'ops:customers:unfreeze',
  'ops:second-factor:remove',
  'ops:kyc:decide',
  'ops:kyb:decide',
  'ops:holds:decide',
  'ops:travel-rule:decide',
  'ops:transfers:resolve',
  'ops:orders:resolve',
  'ops:recon:resolve',
  'ops:approvals:decide',
  'ops:limits:change',
  'ops:outbox:manage',
  'ops:alerts:take',
  'ops:integrations:manage',
]

/**
 * The matrix: every role and the permissions it holds. Pure data, so a
 * review of who can do what is a review of this object. docs/ops.md
 * has it as a table, with the reason for each row.
 *
 * - A reviewer works the queues: reads everything a decision needs and
 *   decides identity checks, business applications, holds and Travel
 *   Rule records. They freeze an account, since that stops money and
 *   cannot wait for an admin. They approve what someone else asked for,
 *   also a transfer or a role an admin asked for, so one admin and one
 *   reviewer are enough for two people. The audit log is not one of those things, and neither
 *   are the integrations.
 * - An admin can do everything, including the actions that move or
 *   return money outside a flow, a customer's limits, the switches of
 *   background work, asking to let a frozen account go on, and asking to
 *   take a lost second factor away.
 * - An auditor reads everything and changes nothing.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  ops_reviewer: [
    'ops:console:access',
    'ops:users:read',
    'ops:customers:read',
    'ops:customers:freeze',
    'ops:kyc:read',
    'ops:kyc:decide',
    'ops:kyb:read',
    'ops:kyb:decide',
    'ops:holds:read',
    'ops:holds:decide',
    'ops:travel-rule:read',
    'ops:travel-rule:decide',
    'ops:transfers:read',
    'ops:orders:read',
    'ops:recon:read',
    'ops:approvals:read',
    'ops:approvals:decide',
    'ops:limits:read',
    'ops:outbox:read',
    'ops:ledger:read',
    'ops:alerts:read',
    'ops:alerts:take',
  ],
  ops_admin: [
    'ops:console:access',
    'ops:users:read',
    'ops:roles:assign',
    'ops:customers:read',
    'ops:customers:freeze',
    'ops:customers:unfreeze',
    'ops:second-factor:remove',
    'ops:kyc:read',
    'ops:kyc:decide',
    'ops:kyb:read',
    'ops:kyb:decide',
    'ops:holds:read',
    'ops:holds:decide',
    'ops:travel-rule:read',
    'ops:travel-rule:decide',
    'ops:transfers:read',
    'ops:transfers:resolve',
    'ops:orders:read',
    'ops:orders:resolve',
    'ops:recon:read',
    'ops:recon:resolve',
    'ops:approvals:read',
    'ops:approvals:decide',
    'ops:limits:read',
    'ops:limits:change',
    'ops:outbox:read',
    'ops:outbox:manage',
    'ops:ledger:read',
    'ops:audit:read',
    'ops:alerts:read',
    'ops:alerts:take',
    'ops:integrations:read',
    'ops:integrations:manage',
  ],
  auditor: [
    'ops:console:access',
    'ops:users:read',
    'ops:customers:read',
    'ops:kyc:read',
    'ops:kyb:read',
    'ops:holds:read',
    'ops:travel-rule:read',
    'ops:transfers:read',
    'ops:orders:read',
    'ops:recon:read',
    'ops:approvals:read',
    'ops:limits:read',
    'ops:outbox:read',
    'ops:ledger:read',
    'ops:audit:read',
    'ops:alerts:read',
    'ops:integrations:read',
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
