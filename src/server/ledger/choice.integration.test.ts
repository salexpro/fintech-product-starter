import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { depositInitiated } from '~domain/ledger/templates'
import { withTx } from '~server/db/client'
import { ledgerStore } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { aboutOf, ledgerActions } from '~test/setup/test-ledger'

import { chooseLedgerStore, tigerBeetleNamespace } from './choice'
import { postgresLedger } from './postgres'

// Which store a database's ledger is in. All of it is in Postgres, so
// none of this needs a TigerBeetle

vi.stubEnv('LEDGER_STORE', 'postgres')

let t: TestDb
beforeEach(async () => {
  t = await createTestDb()
})
afterEach(() => t.close())

const row = async () => (await t.db.select().from(ledgerStore))[0]

/** A post to Postgres, as an app with that setting makes it. */
async function postToPostgres(work: () => Promise<unknown> = async () => {}) {
  const { customerId } = await ledgerActions(() => t).newCustomer()
  const deposit = { transferId: randomUUID(), customerId, amount: 100n }
  await withTx(t.db, async (tx) => {
    const initiated = depositInitiated(deposit)
    await postgresLedger.post(tx, aboutOf(initiated), initiated)
    await work()
  })
}

describe('the store of a database', () => {
  it.each(['postgres', 'tigerbeetle'] as const)(
    'is written once, and stays: %s',
    async (store) => {
      await chooseLedgerStore(t.db, store)
      const first = await row()
      expect(first).toMatchObject({ store })
      await chooseLedgerStore(t.db, store)
      expect(await row()).toEqual(first)

      const other = store === 'postgres' ? 'tigerbeetle' : 'postgres'
      await expect(chooseLedgerStore(t.db, other)).rejects.toThrow(
        `LEDGER_STORE is ${other}, and the ledger of this database is in ${store}. It cannot move. Set LEDGER_STORE to ${store}.`
      )
      expect(await row()).toEqual(first)

      for (const change of [
        t.db.update(ledgerStore).set({ store: other }),
        t.db.update(ledgerStore).set({ namespace: randomUUID() }),
        t.db.delete(ledgerStore),
      ]) {
        expect((await pgError(change)).code).toBe('23001')
      }
    }
  )

  it('is chosen by one of two apps that start at once', async () => {
    const outcomes = await Promise.allSettled([
      chooseLedgerStore(t.db, 'postgres'),
      chooseLedgerStore(t.db, 'tigerbeetle'),
      chooseLedgerStore(t.db, 'postgres'),
      chooseLedgerStore(t.db, 'tigerbeetle'),
    ])
    const { store } = await row()
    expect(outcomes.map(({ status }) => status)).toEqual(
      ['postgres', 'tigerbeetle', 'postgres', 'tigerbeetle'].map((asked) =>
        asked === store ? 'fulfilled' : 'rejected'
      )
    )
  })

  it('is not TigerBeetle once the database has a ledger in Postgres', async () => {
    await postToPostgres()
    await expect(chooseLedgerStore(t.db, 'tigerbeetle')).rejects.toThrow(
      'LEDGER_STORE is tigerbeetle, and this database has a ledger in Postgres already.'
    )
    expect(await row()).toBeUndefined()
    await chooseLedgerStore(t.db, 'postgres')
    expect(await row()).toMatchObject({ store: 'postgres' })
  })

  it('waits for a post to Postgres that is under way, and then sees it', async () => {
    let choosing: Promise<unknown> | undefined
    await postToPostgres(async () => {
      choosing = chooseLedgerStore(t.db, 'tigerbeetle')
      choosing.catch(() => {})
      await vi.waitFor(async () => {
        const { rowCount } = await t.pool.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`
        )
        expect(rowCount).toBe(1)
      })
    })
    await expect(choosing).rejects.toThrow('has a ledger in Postgres already')
  })

  it('refuses every balance in Postgres once it is TigerBeetle', async () => {
    await chooseLedgerStore(t.db, 'tigerbeetle')
    expect(await pgError(postToPostgres())).toMatchObject({
      code: '55000',
      message: 'this ledger keeps its balances in TigerBeetle',
    })
  })

  it('has a namespace for TigerBeetle only when that was chosen', async () => {
    await expect(tigerBeetleNamespace(t.db)).rejects.toThrow(
      'No ledger store was chosen for this database.'
    )
    await chooseLedgerStore(t.db, 'postgres')
    await expect(tigerBeetleNamespace(t.db)).rejects.toThrow(
      'LEDGER_STORE is tigerbeetle, and the ledger of this database is in postgres.'
    )
  })
})

describe('at server boot', () => {
  /** Starts with these settings, and says how the process would end. */
  async function boot(settings: Record<string, string>) {
    for (const [name, value] of Object.entries(settings)) {
      vi.stubEnv(name, value)
    }
    // The settings and the pool are read once in a process
    vi.resetModules()
    const { chooseLedgerStoreOrExit } = await import('./choice')
    const { closeDb } = await import('~server/db/client')
    const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never)
    const said = vi.spyOn(console, 'error').mockReturnValue()
    try {
      await chooseLedgerStoreOrExit()
      // On Postgres the start does not wait, so give it a moment
      await vi.waitFor(() => expect(exit).toHaveBeenCalled()).catch(() => {})
      return { exit: exit.mock.calls, said: String(said.mock.calls[0]?.[0]) }
    } finally {
      await closeDb()
      vi.restoreAllMocks()
      vi.stubEnv('LEDGER_STORE', 'postgres')
      vi.stubEnv('DATABASE_URL', undefined)
    }
  }

  it('stops the process when the setting is not the store of the database', async () => {
    await chooseLedgerStore(t.db, 'tigerbeetle')
    const { exit, said } = await boot({ DATABASE_URL: t.url })
    expect(exit).toEqual([[1]])
    expect(said).toBe(
      'LEDGER_STORE is postgres, and the ledger of this database is in tigerbeetle. It cannot move. Set LEDGER_STORE to tigerbeetle.'
    )
  })

  it('writes the store down the first time', async () => {
    const settings = { DATABASE_URL: t.url, LEDGER_STORE: 'tigerbeetle' }
    expect((await boot(settings)).exit).toEqual([])
    expect(await row()).toMatchObject({ store: 'tigerbeetle' })
  })

  it('goes on without a database on Postgres, and not on TigerBeetle', async () => {
    const DATABASE_URL = 'postgres://acme:acme@127.0.0.1:1/acme'
    expect((await boot({ DATABASE_URL })).exit).toEqual([])
    expect(
      (await boot({ DATABASE_URL, LEDGER_STORE: 'tigerbeetle' })).exit
    ).toEqual([[1]])
  })
})
