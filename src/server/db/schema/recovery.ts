import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, uuid } from 'drizzle-orm/pg-core'

import {
  RECOVERY_KINDS,
  type RecoveryKind,
} from '../../../domain/recovery/recovery'
import { oneOf, timestamptz } from './columns'

/**
 * Every step somebody took to get back into an account, with the time until
 * which nothing leaves it. A row is written in the transaction of the step
 * and never changed: there is no way in the app to end a hold early.
 */
export const accountRecoveries = pgTable(
  'account_recoveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The id the auth provider gives the user. No foreign key. */
    userId: text('user_id').notNull(),
    kind: text('kind').$type<RecoveryKind>().notNull(),
    /** The address the person had then. The mail about it goes there. */
    email: text('email').notNull(),
    at: timestamptz('at').notNull(),
    /** Worked out when it happened, so a new setting changes no hold. */
    holdsUntil: timestamptz('holds_until').notNull(),
  },
  (table) => [
    check('account_recoveries_kind_check', oneOf(table.kind, RECOVERY_KINDS)),
    check(
      'account_recoveries_hold_check',
      sql`${table.holdsUntil} > ${table.at}`
    ),
    // What every payment asks
    index('account_recoveries_hold_idx').on(table.userId, table.holdsUntil),
    // What every sign-in asks: the ones of the last minutes
    index('account_recoveries_at_idx').on(table.at),
  ]
)
