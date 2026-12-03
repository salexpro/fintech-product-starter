import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inject } from 'vitest'

import { databaseUrlFor } from '~test/setup/integration.global'

import { applyMigrations } from '../../../scripts/deploy/migrate'
import { migrationsFolder } from './migrate'

// The deploy step's migration on a real, empty database: it builds the
// schema, a second run finds nothing to do, two runs at once take turns,
// and nothing is seeded.

const name = `deploy_${randomBytes(6).toString('hex')}`
let url: string

async function admin<T>(work: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: inject('testDb').adminUrl })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

async function query<T>(text: string): Promise<T[]> {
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

const applied = async () =>
  (
    await query<{ count: number }>(
      'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations'
    )
  )[0].count

beforeAll(async () => {
  await admin((client) => client.query(`CREATE DATABASE "${name}"`))
  url = databaseUrlFor(inject('testDb').adminUrl, name)
})

afterAll(() =>
  admin((client) =>
    client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  )
)

describe('applyMigrations', () => {
  it('builds the schema on an empty database through the direct connection', async () => {
    await applyMigrations(url, 'direct')
    expect(await applied()).toBe(journal.entries.length)
    const tables = await query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    )
    expect(tables.map((table) => table.table_name)).toEqual(
      expect.arrayContaining(['transfers', 'outbox_events', 'demo_meta'])
    )
  })

  it('seeds nothing: no reference data, no people, no demo record', async () => {
    for (const table of [
      'auth_user',
      'customers',
      'demo_meta',
      'ledger_accounts',
    ]) {
      const [{ count }] = await query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table}`
      )
      expect(count, table).toBe(0)
    }
  })

  it('finds nothing to do the second time, and two runs at once take turns', async () => {
    await applyMigrations(url, 'direct')
    await Promise.all([
      applyMigrations(url, 'direct'),
      applyMigrations(url, 'direct'),
    ])
    expect(await applied()).toBe(journal.entries.length)
  })

  it('leaves no lock behind once it ends', async () => {
    const locks = await query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_locks
        WHERE locktype = 'advisory'
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
    )
    expect(locks[0].count).toBe(0)
  })
})
