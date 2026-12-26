import 'server-only'

import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgUUID, type PgTable } from 'drizzle-orm/pg-core'

import type { Tx } from '~server/db/client'

import { withTimes, type NewRow } from './drive'

/**
 * Rows on their way into the database, held back until all of them are
 * there, so each table gets one INSERT however many records they are of.
 *
 * `tx` stands in for a transaction in code that only adds rows, as the
 * transitions log, the audit log, the outbox and the store of the mock
 * providers do. It answers an insert with the row, the way Postgres
 * would, and knows nothing else: a read or an update on it throws.
 */
export class HeldRows {
  /** The moment the next rows are from. */
  at = new Date(0)

  readonly #rows = new Map<PgTable, { at: Date; row: NewRow }[]>()

  readonly tx = {
    insert: (table: PgTable) => ({
      values: (given: NewRow | NewRow[]) => {
        const rows = [given].flat().map((row) => this.add(table, row))
        const answer = Object.assign(Promise.resolve(rows), {
          returning: () => Promise.resolve(rows),
          // An id is new here every time, so nothing is there already
          onConflictDoNothing: () => answer,
        })
        return answer
      },
    }),
  } as unknown as Tx

  /** Holds a row back, with the id and the times Postgres would give it. */
  add<Table extends PgTable>(table: Table, row: Table['$inferInsert']): NewRow {
    const { id } = getTableColumns(table) as Record<string, unknown>
    const kept = withTimes(
      table,
      is(id, PgUUID) ? { id: crypto.randomUUID(), ...row } : { ...row },
      () => this.at
    )
    const rows = this.#rows.get(table) ?? []
    rows.push({ at: this.at, row: kept })
    this.#rows.set(table, rows)
    return kept
  }

  /** What is held back for a table, in the order it was added. */
  of(table: PgTable): { at: Date; row: NewRow }[] {
    return this.#rows.get(table) ?? []
  }

  /**
   * Writes everything, table by table in the order given, and the oldest
   * row of a table first: the logs are read by the order they were
   * written in.
   */
  async write(tx: Tx, tables: readonly PgTable[]): Promise<void> {
    for (const table of this.#rows.keys()) {
      if (!tables.includes(table)) {
        throw new Error(`Nobody writes the rows of ${getTableName(table)}`)
      }
    }
    for (const table of tables) {
      const rows = this.of(table)
        .toSorted((a, b) => a.at.getTime() - b.at.getTime())
        .map(({ row }) => row)
      if (rows.length > 0) await tx.insert(table).values(rows as never)
    }
    this.#rows.clear()
  }
}
