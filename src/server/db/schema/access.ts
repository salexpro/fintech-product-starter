import { check, index, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'

import { ROLES, type Role } from '../../../domain/authz/roles'
import { oneOf, timestamptz } from './columns'

/**
 * The roles each user holds, one row per user and role. What a role may
 * do is code, in src/domain/authz.
 *
 * `user_id` is the id the auth provider gives the user. It has no
 * foreign key on purpose: with Auth0 or Clerk the user lives outside
 * this database.
 */
export const userRoles = pgTable(
  'user_roles',
  {
    userId: text('user_id').notNull(),
    role: text('role').$type<Role>().notNull(),
    /** The user id of whoever gave the role, or `system` for the seed. */
    grantedBy: text('granted_by').notNull().default('system'),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.role] }),
    check('user_roles_role_check', oneOf(table.role, ROLES)),
    // "Who holds this role?"
    index('user_roles_role_idx').on(table.role),
  ]
)
