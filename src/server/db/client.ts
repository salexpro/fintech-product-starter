import 'server-only'

import { sql } from 'drizzle-orm'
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
  // The same for a client in use. When the server ends its connection,
  // as a timeout of the demo reset's transaction does, the queries on
  // it fail and the pool drops it on release; its own error event
  // would otherwise stop the process.
  pool.on('connect', (client) => client.on('error', () => {}))
  return pool
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema })
}

// One pool per process. In development Next.js reloads modules, so the
// pool lives on globalThis to survive a reload instead of leaking.
const store = globalThis as typeof globalThis & {
  __acmeDb?: { pool: Pool; db: Db }
  __acmeMockProviderDb?: { pool: Pool; db: Db }
  __acmeImmediateDb?: { pool: Pool; db: Db }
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

/** Connections in the pool of the mock providers. */
export const MOCK_PROVIDER_POOL_MAX = 2

/**
 * The mock providers' own pool, on the same database as the app's.
 *
 * A mock keeps its state in the database, through statements of its
 * own that commit at once (src/server/providers/mock/store.ts). It is
 * called from a handler that holds a transaction on the app's pool. On
 * that same pool, runs that overlap could hold every connection, each
 * waiting for one more for its mock, and nothing would move until the
 * connect timeout failed a handler. On a pool of its own a mock's
 * statement never waits behind the transactions that wait for it.
 *
 * It is small, made on the first mock call and never by a real
 * adapter, so a deployment on real providers opens no extra
 * connection. closeDb closes it with the app's.
 */
export function getMockProviderDb(): Db {
  if (!store.__acmeMockProviderDb) {
    const pool = createPool(databaseUrl(), {
      max: MOCK_PROVIDER_POOL_MAX,
      application_name: 'acme-mock-providers',
    })
    store.__acmeMockProviderDb = { pool, db: createDb(pool) }
  }
  return store.__acmeMockProviderDb.db
}

/** Connections in the pool for statements that commit at once. */
export const IMMEDIATE_POOL_MAX = 2

/**
 * The pool for a statement that has to commit at once while the request
 * that runs it holds a transaction open: the audit row of a refusal, and
 * using up a passkey challenge. Both have to survive the rollback.
 *
 * On the app's pool, a burst of such requests could hold every
 * connection, each waiting for one more, and nothing on the instance
 * would move until the connect timeout. Here a statement waits only for
 * others like it, and each is short: one insert, update, delete or read
 * by key. Never open a transaction on it, or run a statement that waits
 * for a lock an open request can hold. A recovery is the exception. It may
 * hold a row that is counted or used up here, such as the tries at a second
 * factor (countTry in second-factor.ts), but it needs nothing more from this
 * pool by then, and is about to end.
 *
 * It is small and made on first use, as the mock providers' pool is.
 */
export function getImmediateDb(): Db {
  if (!store.__acmeImmediateDb) {
    const pool = createPool(databaseUrl(), {
      max: IMMEDIATE_POOL_MAX,
      application_name: 'acme-immediate',
    })
    store.__acmeImmediateDb = { pool, db: createDb(pool) }
  }
  return store.__acmeImmediateDb.db
}

/**
 * Closes the shared pool, and the two small pools with it. For
 * scripts and tests; the app never calls it.
 */
export async function closeDb() {
  const pools = [
    store.__acmeDb,
    store.__acmeMockProviderDb,
    store.__acmeImmediateDb,
  ]
  store.__acmeDb = undefined
  store.__acmeMockProviderDb = undefined
  store.__acmeImmediateDb = undefined
  await Promise.all(pools.map((current) => current?.pool.end()))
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

/** How long a request waits for a lock that another one holds. */
export const REQUEST_LOCK_WAIT_MS = 3_000

/**
 * For what has to get through behind a payment that is being handed to a
 * provider: a freeze, and an owner who gets back in. Longer than any call to a
 * provider (PROVIDER_DEADLINE_MS).
 */
export const LONG_LOCK_WAIT_MS = 15_000

/**
 * Ends the wait for a lock after a few seconds, for the rest of the
 * transaction. Each request that waits holds a connection of the small pool.
 * Without an end, a queue behind one customer takes all of them, and nobody
 * else is served.
 */
export const capLockWaits = (tx: Tx, ms = REQUEST_LOCK_WAIT_MS) =>
  tx.execute(sql`SELECT set_config('lock_timeout', ${`${ms}ms`}, true)`)
