import { sql, type SQL } from 'drizzle-orm'
import {
  integer,
  numeric,
  timestamp,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

/**
 * An amount in minor units: numeric(38,0) in Postgres, bigint in
 * TypeScript. Never a float on either side.
 */
export const minorUnits = (name: string) =>
  numeric(name, { precision: 38, scale: 0, mode: 'bigint' })

/** A point in time, stored with its time zone. */
export const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' })

/**
 * How often a row has changed: 1 when it is made, and one more after
 * every update. A row that people act on carries one, so a write can
 * tell that the row is no longer what its sender looked at (see "Rows
 * that people act on" in docs/api.md).
 *
 * The database does the counting, not the code. The table's custom
 * migration attaches the trigger with `SELECT attach_row_version('t')`
 * (migration 0018_row_version), and from then on every update adds
 * exactly one: through the query builder or by hand, an update that
 * sets the version itself or writes back a spread of the row, an upsert
 * and an UPDATE ... FROM alike. A value an update gives the column is
 * ignored. A test fails for any table with a version column and no
 * trigger, so a forgotten one is caught.
 *
 * The column is always called `version`: the trigger sets it by name.
 */
export const rowVersion = () => integer('version').notNull().default(1)

/**
 * The body of a CHECK that limits a text column to a fixed list. Text
 * with a CHECK is easier to extend in a migration than a Postgres enum.
 * The values come from constants in the code, never from input.
 */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  const list = values.map((value) => `'${value.replace(/'/g, "''")}'`)
  return sql`${column} in (${sql.raw(list.join(', '))})`
}
