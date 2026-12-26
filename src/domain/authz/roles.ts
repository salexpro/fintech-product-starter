import { z } from 'zod'

/**
 * The roles a person can hold. The list is also a CHECK on `user_roles`,
 * so a row cannot carry a role the code does not know.
 */
export const ROLES = [
  /** A customer of the product. */
  'customer',
  /** Staff who work the review queues in the ops console. */
  'ops_reviewer',
  /** Staff who can also change roles and system settings. */
  'ops_admin',
  /** Read-only access to the ops console, for audits. */
  'auditor',
] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  customer: 'Customer',
  ops_reviewer: 'Ops reviewer',
  ops_admin: 'Ops admin',
  auditor: 'Auditor',
}

/** What a role is for, for whoever gives it. ROLE_PERMISSIONS decides. */
export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  customer: 'Has an account in the app, and moves their own money.',
  ops_reviewer:
    'Works the queues: reviews, holds, Travel Rule records and requests for a second person.',
  ops_admin:
    'Does that, ends what is stuck, and changes roles, switches and integrations.',
  auditor: 'Reads the console and the audit log, and changes nothing.',
}

export function isRole(value: unknown): value is Role {
  return (
    typeof value === 'string' && (ROLES as readonly string[]).includes(value)
  )
}

export const roleSchema = z.enum(ROLES)

/** A set of roles in the order of ROLES, without duplicates. */
export function normalizeRoles(roles: readonly Role[]): Role[] {
  return ROLES.filter((role) => roles.includes(role))
}

/** The roles a request may assign: each one known, none twice. */
export const roleSetSchema = z
  .array(roleSchema)
  .max(ROLES.length)
  .refine((roles) => new Set(roles).size === roles.length, {
    error: 'A role can be listed once',
  })
  .transform((roles) => normalizeRoles(roles))
