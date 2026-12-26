import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core'

import { LEVEL_NOTES, type LevelNote } from '../../../domain/limits/level-gate'
import { LIMIT_LEVELS, type LimitLevel } from '../../../domain/limits/levels'
import { oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * The level of limits staff put a customer on, one row per customer they
 * did that for. Whoever has none is on the level of their time here
 * (levelAt in src/domain/limits/levels.ts). It is the last change alone:
 * those before it are in the audit log.
 */
export const customerLevels = pgTable(
  'customer_levels',
  {
    customerId: uuid('customer_id')
      .primaryKey()
      .references(() => customers.id),
    level: text('level').$type<LimitLevel>().notNull(),
    /** Why, as a code of a fixed list. */
    note: text('note').$type<LevelNote>().notNull(),
    /** Who set it, or approved it when it took two people. */
    setBy: text('set_by').notNull(),
    setAt: timestamptz('set_at').notNull(),
    version: rowVersion(),
  },
  (table) => [
    check('customer_levels_level_check', oneOf(table.level, LIMIT_LEVELS)),
    check('customer_levels_note_check', oneOf(table.note, LEVEL_NOTES)),
  ]
)
