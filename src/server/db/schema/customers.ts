import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  CUSTOMER_KINDS,
  CUSTOMER_STATUSES,
  type CustomerKind,
  type CustomerStatus,
} from '../../../domain/customers/customer'
import { oneOf, rowVersion, timestamptz } from './columns'

/**
 * One row per person or business that holds money here. The ledger account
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
    /**
     * Whether the customer is a person or a business. An application
     * points at the id and the kind together, so the database refuses
     * an identity application of a business, a business application of a
     * person, and a change of kind once either exists.
     */
    kind: text('kind').$type<CustomerKind>().notNull().default('person'),
    status: text('status').$type<CustomerStatus>().notNull().default('active'),
    /**
     * When the identity checks passed. Null until they do, and until
     * then the customer cannot move money.
     */
    verifiedAt: timestamptz('verified_at'),
    /**
     * How often the account was frozen. A transfer, an order and a
     * conversion keep the count they were asked for under, so that one
     * that was on its way at a freeze is known for good, also once the
     * account goes on (src/server/customers/standing.ts). A count, and not
     * a time: it needs no clock, and the lock of this row puts a request
     * before a freeze or after it.
     */
    freezes: integer('freezes').notNull().default(0),
    version: rowVersion(),
    /**
     * Written by the code that opens the record, from the app's clock and
     * so to the millisecond: the list of the ops console pages by it.
     */
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /**
     * Set by Drizzle on every update made through the query builder, so
     * a change of status or a verification stamps it without being
     * asked. A statement written by hand has to set it itself.
     */
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check('customers_status_check', oneOf(table.status, CUSTOMER_STATUSES)),
    check('customers_kind_check', oneOf(table.kind, CUSTOMER_KINDS)),
    check('customers_freezes_check', sql`${table.freezes} >= 0`),
    // What the applications' foreign keys point at
    unique('customers_id_kind_unique').on(table.id, table.kind),
    // The ops console's list, the newest first
    index('customers_created_idx').on(table.createdAt.desc(), table.id.desc()),
  ]
)
