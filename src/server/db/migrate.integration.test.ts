import { drizzle } from 'drizzle-orm/node-postgres'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client, Pool } from 'pg'
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest'

import { databaseUrlFor } from '~test/setup/integration.global'

import type { Db } from './client'
import { runMigrations } from './migrate'

// A deploy changes the tables while the version before it still serves
// requests. Small made-up migrations here, on a real database, against a
// request that has one of their tables and wants another.

const LEDGER = `CREATE TABLE customers (id int PRIMARY KEY, note text);
--> statement-breakpoint
CREATE TABLE transfers (id int PRIMARY KEY, note text);
--> statement-breakpoint
INSERT INTO customers VALUES (1); INSERT INTO transfers VALUES (1);`
/** Takes transfers first and customers after it. A request does the reverse. */
const BOTH = `ALTER TABLE transfers ADD COLUMN level int;
--> statement-breakpoint
ALTER TABLE customers ADD COLUMN level int;`

let name: string
let url: string
let pool: Pool
let folder: string
let request: Client

const asAdmin = async (text: string) => {
  const client = new Client({ connectionString: inject('testDb').adminUrl })
  await client.connect()
  await client.query(text).finally(() => client.end())
}

/** Writes migrations the way drizzle-kit does. */
function migrations(files: Record<string, string>) {
  mkdirSync(join(folder, 'meta'), { recursive: true })
  const entries = Object.entries(files).map(([tag, text], idx) => {
    writeFileSync(join(folder, `${tag}.sql`), text)
    return { idx, version: '7', when: 1_000 + idx, tag, breakpoints: true }
  })
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ entries })
  )
}

const run = (options = {}) =>
  runMigrations(drizzle(pool) as unknown as Db, { folder, ...options })

const applied = async () =>
  (
    await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations'
    )
  ).rows[0].count
const columnsOf = async (table: string) =>
  (
    await pool.query<{ column_name: string }>(
      'SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY 1',
      [table]
    )
  ).rows.map((row) => row.column_name)

/** Until the migration stands in line for a table that is held. */
async function untilItWaits() {
  for (;;) {
    const { rows } = await pool.query(
      'SELECT 1 FROM pg_locks WHERE NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())'
    )
    if (rows.length > 0) return
    await sleep(5)
  }
}

beforeEach(async () => {
  name = `migrate_${randomBytes(6).toString('hex')}`
  await asAdmin(`CREATE DATABASE "${name}"`)
  // Postgres ends the one of two that looks first. Which one that is depends
  // on who waited longer, so here it is always the request, after a second
  await asAdmin(`ALTER DATABASE "${name}" SET deadlock_timeout = '1min'`)
  url = databaseUrlFor(inject('testDb').adminUrl, name)
  pool = new Pool({ connectionString: url })
  request = new Client({ connectionString: url })
  await request.connect()
  await request.query("SET deadlock_timeout = '1s'")
  folder = mkdtempSync(join(tmpdir(), 'migrations-'))
  migrations({ '0000_ledger': LEDGER })
  await run()
})
afterEach(async () => {
  await request.end()
  await pool.end()
  await asAdmin(`DROP DATABASE "${name}" WITH (FORCE)`)
  rmSync(folder, { recursive: true })
})

describe('a migration next to a running app', () => {
  it('gives way to a request that has one of its tables and wants the other', async () => {
    migrations({ '0000_ledger': LEDGER, '0001_levels': BOTH })
    await request.query('BEGIN')
    await request.query('SELECT 1 FROM customers WHERE id = 1 FOR UPDATE')
    const migrating = run()
    // It has transfers by now and waits for customers
    await untilItWaits()

    // The request goes through all the same. Neither is ended as a deadlock
    await request.query("UPDATE transfers SET note = 'sent' WHERE id = 1")
    await request.query('COMMIT')

    await migrating
    expect(await columnsOf('transfers')).toContain('level')
    expect(await columnsOf('customers')).toContain('level')
    expect(await applied()).toBe(2)
  })

  it('names the one that found no gap, and keeps those before it', async () => {
    migrations({
      '0000_ledger': LEDGER,
      '0001_alone': 'CREATE TABLE levels (id int);',
      '0002_levels': BOTH,
      '0003_after': 'CREATE TABLE after_it (id int);',
    })
    await request.query('BEGIN')
    await request.query('SELECT 1 FROM customers WHERE id = 1 FOR UPDATE')

    await expect(run({ tries: 2, pauseMs: 1 })).rejects.toThrow(
      /^0002_levels needs a table that was in use at each of 2 tries/
    )
    expect(await applied()).toBe(2)
    expect(await columnsOf('levels')).toEqual(['id'])
    // Nothing of it, though it had this table
    expect(await columnsOf('transfers')).toEqual(['id', 'note'])

    // It goes on from there
    await request.query('COMMIT')
    await run()
    expect(await applied()).toBe(4)
  })

  it('gets past the cleaning Postgres does of a table by itself', async () => {
    // At work within a second, and slowed down to take as long as that of a
    // large table
    // Postgres ends it for whoever has waited this long, a second by itself
    await pool.end()
    const options = '-c deadlock_timeout=1s'
    pool = new Pool({ connectionString: url, options })
    await asAdmin("ALTER SYSTEM SET autovacuum_naptime = '1s'")
    await asAdmin('SELECT pg_reload_conf()')
    try {
      await pool.query(`ALTER TABLE transfers SET (
        autovacuum_vacuum_insert_threshold = 1,
        autovacuum_vacuum_insert_scale_factor = 0,
        autovacuum_vacuum_cost_delay = 100, autovacuum_vacuum_cost_limit = 1)`)
      await pool.query(
        "INSERT INTO transfers SELECT n, repeat('x', 400) FROM generate_series(2, 20000) n"
      )
      const isCleaning = async () =>
        (
          await pool.query(
            `SELECT 1 FROM pg_stat_activity
              WHERE backend_type = 'autovacuum worker'
                AND datname = current_database() AND query LIKE '%transfers%'`
          )
        ).rowCount === 1
      while (!(await isCleaning())) await sleep(100)
      // Once ended it comes back after a minute, as Postgres has it by itself
      await asAdmin('ALTER SYSTEM RESET autovacuum_naptime')
      await asAdmin('SELECT pg_reload_conf()')

      migrations({ '0000_ledger': LEDGER, '0001_levels': BOTH })
      await run({ tries: 4 })
      expect(await columnsOf('transfers')).toContain('level')
    } finally {
      await asAdmin('ALTER SYSTEM RESET autovacuum_naptime')
      await asAdmin('SELECT pg_reload_conf()')
    }
  })

  it('does not try a migration again that is wrong', async () => {
    migrations({
      '0000_ledger': LEDGER,
      '0001_wrong': 'ALTER TABLE nowhere ADD x int;',
    })
    await expect(run()).rejects.toMatchObject({ cause: { code: '42P01' } })
    expect(await applied()).toBe(1)
  })
})
