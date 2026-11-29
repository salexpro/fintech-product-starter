import { sql, type SQL } from 'drizzle-orm'
import { numeric, timestamp, type AnyPgColumn } from 'drizzle-orm/pg-core'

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
 * The body of a CHECK that limits a text column to a fixed list. Text
 * with a CHECK is easier to extend in a migration than a Postgres enum.
 * The values come from constants in the code, never from input.
 */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  const list = values.map((value) => `'${value.replace(/'/g, "''")}'`)
  return sql`${column} in (${sql.raw(list.join(', '))})`
}
