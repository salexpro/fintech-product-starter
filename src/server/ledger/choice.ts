import 'server-only'

import { sql } from 'drizzle-orm'

import type { LedgerStore } from '~domain/ledger/stores'
import { EnvError } from '~lib/env'
import { getDb, withTx, type Db, type Executor } from '~server/db/client'
import { ledgerJournals, ledgerStore, ledgerSweep } from '~server/db/schema'
import { isDatabaseConfigured, serverEnv } from '~server/env'

/**
 * The store of this database's ledger, as its one row in ledger_store
 * says. It is written the first time the app starts, and a setting that
 * disagrees with it stops the app.
 */

/**
 * Whether the ledger is in TigerBeetle, for what only that store needs: the
 * job that compares it with the register, and what staff read of that.
 */
export const isInTigerBeetle = () => serverEnv().LEDGER_STORE === 'tigerbeetle'

/**
 * Names this very database: its server and its number there. A copy has
 * the row of the database it was made from, and another name. A server
 * restored from its own files has the same one, as it should.
 *
 * Only for TigerBeetle. In Postgres a copy has a ledger of its own.
 */
const thisDatabase = (store: LedgerStore) =>
  store === 'postgres'
    ? sql<null>`null`
    : sql<string>`(
        SELECT s.system_identifier || '/' || d.oid
          FROM pg_control_system() s, pg_database d
         WHERE d.datname = current_database())`

/**
 * Names this database as it runs now: thisDatabase, and the timeline of its
 * log. Postgres begins a new timeline when it is recovered from a backup and
 * its log, and when a standby takes over. Either may have lost what was
 * committed last, and TigerBeetle has it still.
 *
 * A snapshot of the disk that is put back has the same name, and so has a dump
 * that is loaded into the same database. The runbook has a step for those.
 */
export const thisPostgres = sql<string>`(
  ${thisDatabase('tigerbeetle')} || '/' ||
  left(pg_walfile_name(pg_current_wal_lsn()), 8))`

/**
 * Checks that this database's ledger is in `store`, and returns its
 * namespace. Null when no store was ever chosen.
 */
async function namespaceIn(
  db: Executor,
  store: LedgerStore
): Promise<string | null> {
  const [row] = await db
    .select({
      store: ledgerStore.store,
      namespace: ledgerStore.namespace,
      database: ledgerStore.database,
      thisDatabase: thisDatabase(store),
    })
    .from(ledgerStore)
  if (!row) return null
  if (row.store !== store) {
    throw new EnvError(
      `LEDGER_STORE is ${store}, and the ledger of this database is in ${row.store}. It cannot move. Set LEDGER_STORE to ${row.store}.`
    )
  }
  // A copy would move the money of the first one
  if (row.database !== row.thisDatabase) {
    throw new EnvError(
      `This database is a copy, and its ledger in TigerBeetle belongs to the database it was made from. If that one is gone for good and this one takes its place, set "database" in ledger_store to ${row.thisDatabase}. Never do that for a second one.`
    )
  }
  return row.namespace
}

/** The namespace of a ledger in TigerBeetle. Asked before every use of it. */
export async function tigerBeetleNamespace(db: Executor): Promise<string> {
  const namespace = await namespaceIn(db, 'tigerbeetle')
  if (!namespace) {
    throw new EnvError(
      'No ledger store was chosen for this database. The app does that when it starts.'
    )
  }
  return namespace
}

/**
 * Writes down the store of a database that has none yet, and refuses one
 * that is not its own. TigerBeetle needs a ledger with no history, because
 * nothing imports one.
 */
export async function chooseLedgerStore(db: Db, store: LedgerStore) {
  if (await namespaceIn(db, store)) return
  await withTx(db, async (tx) => {
    if (store === 'tigerbeetle') {
      // An app on Postgres may be posting right now. This waits for it, and
      // what it posts later is refused (ledger_balances_kept_here)
      await tx.execute(sql`LOCK TABLE ${ledgerJournals} IN SHARE MODE`)
      const [journal] = await tx
        .select({ id: ledgerJournals.id })
        .from(ledgerJournals)
        .limit(1)
      if (journal) {
        throw new EnvError(
          'LEDGER_STORE is tigerbeetle, and this database has a ledger in Postgres already. Set it to postgres, or start with an empty database.'
        )
      }
    }
    await tx
      .insert(ledgerStore)
      .values({ store, database: thisDatabase(store) })
      .onConflictDoNothing()
    if (store === 'tigerbeetle') {
      await tx
        .insert(ledgerSweep)
        .values({ postgres: thisPostgres })
        .onConflictDoNothing()
    }
  })
  // Another process may have chosen first
  await namespaceIn(db, store)
}

/**
 * chooseLedgerStore() for server boot: on a store that is not this
 * database's it prints the reason and stops the process.
 *
 * On Postgres the start does not wait for it, and goes on without a
 * database, as it always did: nothing can be posted there meanwhile.
 */
export async function chooseLedgerStoreOrExit() {
  if (!isDatabaseConfigured()) return
  const { LEDGER_STORE: store } = serverEnv()
  const chosen = chooseLedgerStore(getDb(), store).catch((error: unknown) => {
    if (store === 'postgres' && !(error instanceof EnvError)) return
    console.error(error instanceof EnvError ? error.message : error)
    process.exit(1)
  })
  if (store === 'tigerbeetle') await chosen
}
