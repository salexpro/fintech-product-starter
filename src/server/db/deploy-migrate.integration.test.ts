import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, describe, expect, inject, it } from 'vitest'

import { databaseUrlFor } from '~test/setup/integration.global'

import {
  applyMigrations,
  MIGRATION_LOCK,
  runDeployMigration,
} from '../../../scripts/deploy/migrate'
import { migrationsFolder } from './migrate'

// The deploy step's migration on real, empty databases: it builds the
// schema and seeds nothing, a second run finds nothing to do, two runs
// at once take turns on the lock, it checks that the app's database is
// the one it migrated, and a failure says what the database said.

const created: string[] = []

async function admin<T>(work: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: inject('testDb').adminUrl })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/** A new, empty database, and its connection string. */
async function freshDatabase(): Promise<string> {
  const name = `deploy_${randomBytes(6).toString('hex')}`
  await admin((client) => client.query(`CREATE DATABASE "${name}"`))
  created.push(name)
  return databaseUrlFor(inject('testDb').adminUrl, name)
}

afterAll(() =>
  admin(async (client) => {
    for (const name of created) {
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    }
  })
)

async function query<T>(url: string, text: string): Promise<T[]> {
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    return (await client.query(text)).rows as T[]
  } finally {
    await client.end()
  }
}

const journal = JSON.parse(
  readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')
) as { entries: unknown[] }

const applied = async (url: string) =>
  (
    await query<{ count: number }>(
      url,
      'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations'
    )
  )[0].count

const production = (direct: string, app: string) => ({
  MIGRATE_ON_DEPLOY: 'on',
  VERCEL_ENV: 'production',
  DATABASE_URL_UNPOOLED: direct,
  DATABASE_URL: app,
})

describe('applyMigrations', () => {
  it('builds the schema on an empty database, seeds nothing, and finds nothing to do the second time', async () => {
    const url = await freshDatabase()
    await applyMigrations(url, 'direct')
    expect(await applied(url)).toBe(journal.entries.length)
    const tables = await query<{ table_name: string }>(
      url,
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    )
    expect(tables.map((table) => table.table_name)).toEqual(
      expect.arrayContaining(['transfers', 'outbox_events', 'demo_meta'])
    )
    for (const table of [
      'auth_user',
      'customers',
      'demo_meta',
      'ledger_accounts',
    ]) {
      const [{ count }] = await query<{ count: number }>(
        url,
        `SELECT count(*)::int AS count FROM ${table}`
      )
      expect(count, table).toBe(0)
    }

    await applyMigrations(url, 'direct')
    expect(await applied(url)).toBe(journal.entries.length)
  })

  it('has a transaction that stands still for a minute ended, on every new connection', async () => {
    const url = await freshDatabase()
    await applyMigrations(url, 'direct')
    expect(
      await query(url, 'SHOW idle_in_transaction_session_timeout')
    ).toEqual([{ idle_in_transaction_session_timeout: '1min' }])
  })

  it('goes on without that when the role that migrates does not own the database', async () => {
    const url = await freshDatabase()
    const role = `migrates_${randomBytes(6).toString('hex')}`
    await query(url, `CREATE ROLE ${role}`)
    const text = readFileSync(
      join(migrationsFolder, '0073_idle_transactions.sql'),
      'utf8'
    )
    await query(url, `SET ROLE ${role}; ${text}`)
    await query(url, `DROP ROLE ${role}`)
    expect(
      await query(url, 'SHOW idle_in_transaction_session_timeout')
    ).toEqual([{ idle_in_transaction_session_timeout: '0' }])
  })

  it('lets two builds at once on a new database take turns, and both pass', async () => {
    const url = await freshDatabase()
    await Promise.all([
      applyMigrations(url, 'direct'),
      applyMigrations(url, 'direct'),
    ])
    expect(await applied(url)).toBe(journal.entries.length)
  })

  it('waits while another session holds the lock, and goes on once it is let go', async () => {
    const url = await freshDatabase()
    const holder = new Client({ connectionString: url })
    await holder.connect()
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK])
      let settled = false
      const run = applyMigrations(url, 'direct').finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      expect(settled).toBe(false)
      const { rows } = await holder.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_locks l
           JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND NOT l.granted
            AND a.application_name = 'acme-deploy-migrate'`
      )
      expect(rows[0].waiting).toBe(1)
      expect(await applied(url).catch(() => 0)).toBe(0)

      await holder.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK])
      await run
      expect(await applied(url)).toBe(journal.entries.length)
    } finally {
      await holder.end()
    }
  })
})

describe('runDeployMigration, on real databases', () => {
  it('passes when DATABASE_URL reaches the database it migrated', async () => {
    const url = await freshDatabase()
    await runDeployMigration(production(url, url), { log: () => {} })
    expect(await applied(url)).toBe(journal.entries.length)
  })

  it('fails the build when DATABASE_URL reaches another database', async () => {
    const migrated = await freshDatabase()
    const other = await freshDatabase()
    const failed = runDeployMigration(production(migrated, other), {
      log: () => {},
    })
    await expect(failed).rejects.toThrow(
      /DATABASE_URL does not reach the database the migrations went to/
    )
    await failed.catch((error: Error) => {
      expect(error.message).not.toContain(migrated)
      expect(error.message).not.toContain(other)
    })
  })

  it('prints what the database said when a migration fails, and no connection string', async () => {
    const url = await freshDatabase()
    // In the way of the first migration
    await query(url, 'CREATE TABLE assets (id int)')
    const repo = fileURLToPath(new URL('../../..', import.meta.url))
    const result = spawnSync(
      process.execPath,
      [
        join(repo, 'node_modules/tsx/dist/cli.mjs'),
        '--conditions=react-server',
        join(repo, 'scripts/deploy/migrate.ts'),
      ],
      {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          ...production(url, url),
        },
        encoding: 'utf8',
      }
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('The database said:')
    expect(result.stderr).toMatch(/already exists \(42P07\)/)
    expect(result.stderr).not.toContain(url)
    expect(result.stderr).not.toMatch(/postgres(ql)?:\/\//)
  })
})
