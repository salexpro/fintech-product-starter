import { randomBytes } from 'node:crypto'
import { Client, type Pool } from 'pg'
import { inject } from 'vitest'

import { createDb, createPool, type Db } from '~server/db/client'
import { chooseLedgerStore } from '~server/ledger/choice'

import { databaseUrlFor } from './integration.global'

export interface TestDb {
  db: Db
  pool: Pool
  /** Connection string, for tests that open clients of their own. */
  url: string
  name: string
  /** Closes the pool and drops the database. Call it in afterAll. */
  close(): Promise<void>
}

// Any number that every clone agrees on
const CLONE_LOCK = 20_240_417

async function admin<T>(work: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: inject('testDb').adminUrl })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/**
 * A fresh database for one test file, cloned from the migrated template.
 * Files run in parallel and never see each other's rows.
 *
 *   let t: TestDb
 *   beforeAll(async () => { t = await createTestDb() })
 *   afterAll(() => t.close())
 */
export async function createTestDb(
  options: {
    poolMax?: number
    /** Another database to copy, with no open connection. */
    template?: string
  } = {}
): Promise<TestDb> {
  const { adminUrl, template: migrated } = inject('testDb')
  const template = options.template ?? migrated
  const name = `t_${randomBytes(8).toString('hex')}`

  await admin(async (client) => {
    // One clone at a time: concurrent copies of one template can fail.
    await client.query('SELECT pg_advisory_lock($1)', [CLONE_LOCK])
    try {
      await client.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [CLONE_LOCK])
    }
  })

  const url = databaseUrlFor(adminUrl, name)
  const pool = createPool(url, { max: options.poolMax ?? 10 })
  const db = createDb(pool)
  // As an app does when it starts: it gives the ledger of this database a
  // namespace of its own. A copy has the one of its original
  if (process.env.LEDGER_STORE === 'tigerbeetle' && !options.template) {
    await chooseLedgerStore(db, 'tigerbeetle')
  }

  return {
    db,
    pool,
    url,
    name,
    async close() {
      await pool.end()
      await admin((client) =>
        client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      )
    },
  }
}
