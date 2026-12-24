import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * The order of a list that begins with the newest, for its time and its id.
 *
 * It is the order of an index whose columns are declared with `.desc()`: down,
 * and the empty values last. The query helper `desc()` puts them first, and
 * Postgres takes the two for different orders, also when a column is never
 * empty. It would then sort the whole table for one page of the list, which
 * nobody sees while the table is small (newest-first.integration.test.ts).
 */
export const newestFirst = (at: AnyPgColumn, id: AnyPgColumn): SQL[] =>
  [at, id].map((column) => sql`${column} desc nulls last`)
