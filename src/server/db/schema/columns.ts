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
 * Drizzle adds the bump to every update made through the query
 * builder, so no caller can forget it. Two cases have to set it
 * themselves, as `version = version + 1`: a statement written by hand,
 * and an UPDATE ... FROM that joins another table with a version.
 */
export const rowVersion = (name = 'version') =>
  integer(name)
    .notNull()
    .default(1)
    .$onUpdate(() => sql`${sql.identifier(name)} + 1`)

/**
 * The body of a CHECK that limits a text column to a fixed list. Text
 * with a CHECK is easier to extend in a migration than a Postgres enum.
 * The values come from constants in the code, never from input.
 */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  const list = values.map((value) => `'${value.replace(/'/g, "''")}'`)
  return sql`${column} in (${sql.raw(list.join(', '))})`
}
