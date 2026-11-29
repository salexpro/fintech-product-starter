import { sql } from 'drizzle-orm'
import { check, index, integer, pgTable, text } from 'drizzle-orm/pg-core'

import { timestamptz } from './columns'

/**
 * Request counters for the API, one row per operation and caller. A row
 * counts the requests of one fixed window and starts again from one when
 * the next window begins. Postgres is the only store, so every instance
 * of the app sees the same counts.
 */
export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    /** `<operation>:<user or ip>:<id>`. */
    key: text('key').primaryKey(),
    windowStart: timestamptz('window_start').notNull(),
    count: integer('count').notNull(),
    /** The end of the window. Past it the row can be purged. */
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    check('rate_limit_buckets_count_check', sql`${table.count} >= 1`),
    check(
      'rate_limit_buckets_window_check',
      sql`${table.expiresAt} > ${table.windowStart}`
    ),
    // For the purge
    index('rate_limit_buckets_expires_idx').on(table.expiresAt),
  ]
)
