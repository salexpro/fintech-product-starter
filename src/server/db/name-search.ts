import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { nameWords } from './schema/columns'

/**
 * The condition "some part of this name starts with each of these words",
 * in any order and any case: "lee" and "jor le" both find Jordan Lee.
 *
 * It is Postgres's own text search with the `simple` configuration, which
 * knows no language: it lowers the letters and leaves out nothing. An index
 * on the same words (nameWords) answers it, so declare one next to the column.
 *
 * `words` are letters and digits alone (readCustomerSearch), so none can
 * hold a sign that means something in a query.
 */
export function nameStartsWith(
  name: AnyPgColumn,
  words: readonly string[]
): SQL {
  const query = words.map((word) => `${word}:*`).join(' & ')
  return sql`${nameWords(name)} @@ to_tsquery('simple', ${query})`
}
