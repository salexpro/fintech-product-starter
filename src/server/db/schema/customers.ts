import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core'

import {
  CUSTOMER_STATUSES,
  type CustomerStatus,
} from '../../../domain/customers/customer'
import { oneOf, timestamptz } from './columns'

/**
 * One row per person who holds money here. The ledger account
 * `cust:<id>` belongs to it, and every flow points at it.
 *
 * `user_id` is the id the auth provider gives the user, and each user
 * has at most one customer. It has no foreign key on purpose, like
 * `user_roles`: with a hosted identity provider the user lives outside
 * this database (ADR 0008).
 *
 * A row is created with the customer role and is never deleted. Taking
 * the role away leaves the customer and its history in place.
 */
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').notNull().unique(),
    status: text('status').$type<CustomerStatus>().notNull().default('active'),
    /**
     * When the identity checks passed. Null until they do, and until
     * then the customer cannot move money.
     */
    verifiedAt: timestamptz('verified_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check('customers_status_check', oneOf(table.status, CUSTOMER_STATUSES)),
  ]
)
