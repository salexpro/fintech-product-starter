import 'server-only'

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { PgTransactionConfig } from 'drizzle-orm/pg-core'
import { Pool, type PoolConfig } from 'pg'

import { databaseUrl, serverEnv } from '~server/env'

import * as schema from './schema'

/** The Drizzle client over a connection pool. */
export type Db = NodePgDatabase<typeof schema>

/** The client inside a transaction. Queries on it share one connection. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Either one. Functions that only run queries take this. */
export type Executor = Db | Tx

/**
 * A pool sized for serverless: every instance of the app opens its own,
 * so each one stays small and gives idle connections back quickly. Put a
 * transaction pooler in front of Postgres when there are many instances.
 * Nothing here needs a session: locks are transaction scoped and there
 * are no prepared statements or LISTEN.
 */
export function createPool(
  connectionString: string,
  config: PoolConfig = {}
): Pool {
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    application_name: 'acme-app',
    ...config,
  })
  // An idle client can fail when the server closes it. Without a
  // listener that error would stop the process; the pool already drops
  // the client, so there is nothing else to do.
  pool.on('error', () => {})
  return pool
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema })
}

// One pool per process. In development Next.js reloads modules, so the
// pool lives on globalThis to survive a reload instead of leaking.
const store = globalThis as typeof globalThis & {
  __acmeDb?: { pool: Pool; db: Db }
}

/** The shared client. It connects on the first query, not here. */
export function getDb(): Db {
  if (!store.__acmeDb) {
    const pool = createPool(databaseUrl(), {
      max: serverEnv().DATABASE_POOL_MAX,
    })
    store.__acmeDb = { pool, db: createDb(pool) }
  }
  return store.__acmeDb.db
}

/** Closes the shared pool. For scripts and tests; the app never calls it. */
export async function closeDb() {
  const current = store.__acmeDb
  store.__acmeDb = undefined
  await current?.pool.end()
}

/**
 * Runs `work` in one transaction: it commits when the promise resolves
 * and rolls back when it rejects. Everything that must happen together
 * (a balance change, its audit row, its outbox event) goes in one call.
 */
export function withTx<T>(
  db: Db,
  work: (tx: Tx) => Promise<T>,
  config?: PgTransactionConfig
): Promise<T> {
  return db.transaction(work, config)
}
