import { sql } from 'drizzle-orm'
import { boolean, check, integer, pgTable } from 'drizzle-orm/pg-core'

import { timestamptz } from './columns'

/**
 * The demo database's own record: one row at most. `pnpm demo:seed`
 * writes it, and nothing else does, so its presence is what makes a
 * database the demo's. The nightly reset empties every other table and
 * refuses to run where this row is missing (src/server/demo/meta.ts).
 */
export const demoMetaTable = pgTable(
  'demo_meta',
  {
    /**
     * Always true. As the primary key, with the check below, it lets
     * the table hold a single row.
     */
    singleton: boolean('singleton').primaryKey().default(true),
    /** 1 when the database is set up, and one more after each reset. */
    epoch: integer('epoch').notNull().default(1),
    /** When `pnpm demo:seed` first set this database up. */
    seededAt: timestamptz('seeded_at').notNull(),
    /** When the last reset finished. Null until the first one. */
    resetAt: timestamptz('reset_at'),
  },
  (table) => [
    check('demo_meta_singleton_check', sql`${table.singleton}`),
    check('demo_meta_epoch_check', sql`${table.epoch} >= 1`),
  ]
)
