import 'server-only'

import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import type { Db } from './client'

/** Where drizzle-kit writes the SQL files (see drizzle.config.ts). */
export const migrationsFolder = fileURLToPath(
  new URL('./migrations', import.meta.url)
)

/**
 * How long a migration waits for a table that is in use. Postgres looks for a
 * deadlock after a second, and ends one of the two. A migration that has
 * given up by then is not the reason a request fails. With several tables to
 * wait for, one after the other, it still can be, once in a long while.
 */
const LOCK_WAIT_MS = 500
/**
 * Postgres ends its own cleaning of a table for whoever has waited that
 * second. This is long enough for it.
 */
const CLEANING_WAIT_MS = 1_500
/** With the pauses between them, about a minute and a half in all. */
const TRIES = 120
const PAUSE_MS = 250

/** SQLSTATE of a lock that did not come in time, and of a deadlock. */
const TABLE_IN_USE = new Set(['55P03', '40P01'])

function isTableInUse(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as { code?: unknown }
    if (typeof code === 'string' && TABLE_IN_USE.has(code)) return true
  }
  return false
}

/** The tables a migration names. One that it makes is not there yet. */
const tablesIn = (statements: readonly string[]) => [
  ...new Set(
    statements.flatMap((text) =>
      [
        ...text.matchAll(
          /\b(?:TABLE|UPDATE|ON|REFERENCES)\s+(?:"public"\.)?"?(\w+)"?/g
        ),
      ].map(([, name]) => name)
    )
  ),
]

/**
 * Makes Postgres end an autovacuum of these tables. It would go on for as long
 * as it takes, and a migration lets go of a table before Postgres looks at who
 * is in the way. No read and no write waits for the lock that is taken here,
 * so there is time to wait for it.
 */
async function endCleaningOf(db: Db, tables: readonly string[]) {
  for (const table of tables) {
    const { rows } = await db.execute<{ found: string | null }>(
      sql`SELECT to_regclass(${`"${table}"`})::text AS found`
    )
    if (rows[0].found === null) continue
    try {
      await db.transaction(async (tx) => {
        await tx.execute(
          sql.raw(`SET LOCAL lock_timeout = ${CLEANING_WAIT_MS}`)
        )
        await tx.execute(
          sql.raw(`LOCK TABLE "${table}" IN SHARE UPDATE EXCLUSIVE MODE`)
        )
      })
    } catch (error) {
      if (!isTableInUse(error)) throw error
    }
  }
}

export interface MigrateOptions {
  folder?: string
  tries?: number
  pauseMs?: number
}

/**
 * Applies every migration that has not run yet, and records each one in
 * `drizzle.__drizzle_migrations`, where drizzle-kit looks for them.
 *
 * It runs next to the app, which holds the same tables. A request may have
 * one and want another that the migration has. So a migration waits for a
 * table for a moment only, then lets go of all it has and starts again: the
 * requests go on, and the next try finds a gap. Each one is a transaction of
 * its own, which keeps what it holds small. If one fails for good, those
 * before it stay, which is what expand and contract is for (ADR 0002).
 *
 * drizzle's own `migrate` puts all of them into one transaction and waits
 * without an end.
 */
export async function runMigrations(
  db: Db,
  {
    folder = migrationsFolder,
    tries = TRIES,
    pauseMs = PAUSE_MS,
  }: MigrateOptions = {}
): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder: folder })
  const { entries } = JSON.parse(
    readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')
  ) as { entries: { tag: string }[] }

  await db.execute(sql`CREATE SCHEMA IF NOT EXISTS drizzle`)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id serial PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )`)
  const { rows } = await db.execute<{ newest: string | null }>(
    sql`SELECT max(created_at)::text AS newest FROM drizzle.__drizzle_migrations`
  )
  const newest = rows[0].newest

  for (const [index, migration] of migrations.entries()) {
    const { folderMillis, hash, sql: statements } = migration
    if (newest !== null && folderMillis <= Number(newest)) continue

    for (let attempt = 1; ; attempt += 1) {
      try {
        await db.transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${LOCK_WAIT_MS}`))
          for (const statement of statements) {
            await tx.execute(sql.raw(statement))
          }
          await tx.execute(
            sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${hash}, ${folderMillis})`
          )
        })
        break
      } catch (error) {
        if (!isTableInUse(error)) throw error
        if (attempt >= tries) {
          throw new Error(
            `${entries[index].tag} needs a table that was in use at each of ${tries} tries. Nothing of it was applied, and what came before it was. Stop what holds the table, such as a long query, and run it again.`,
            { cause: error }
          )
        }
        await endCleaningOf(db, tablesIn(statements))
        await sleep(pauseMs)
      }
    }
  }
}
