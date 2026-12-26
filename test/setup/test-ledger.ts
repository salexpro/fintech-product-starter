import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'

import { customerAccountCode, type AccountKind } from '~domain/ledger/accounts'
import type { Journal } from '~domain/ledger/journal'
import { depositInitiated, depositSettled } from '~domain/ledger/templates'
import { withTx, type Tx } from '~server/db/client'
import {
  ledgerAccounts,
  type ledgerEntries,
  type ledgerJournals,
} from '~server/db/schema'
import {
  balances,
  openCustomerAccount,
  post,
  type LedgerPort,
  type RecordRef,
} from '~server/ledger'
import { postgresLedger } from '~server/ledger/postgres'

import type { TestDb } from './test-db'

/**
 * Whether this run keeps the ledger in Postgres. For the few tests of what
 * only that store has: `it.runIf(onPostgres)`, each with its reason.
 */
export const onPostgres = process.env.LEDGER_STORE !== 'tigerbeetle'

/** The store of this run itself, to spy on or to post past a watch. */
export const storeOfRun = async (): Promise<LedgerPort> =>
  onPostgres
    ? postgresLedger
    : (await import('~server/ledger/tigerbeetle')).tigerBeetleLedger

/**
 * What every customer or every platform account holds. Read through the
 * port: with TigerBeetle the table ledger_balances is empty, and a test that
 * looks there finds nothing wrong whatever happened.
 */
export async function heldBy({ db }: Pick<TestDb, 'db'>, kind: AccountKind) {
  const accounts = await db
    .select({ code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.kind, kind))
  const held = await Promise.all(
    accounts.map(async ({ code }) =>
      (await balances(db, code)).map((balance) => ({ code, ...balance }))
    )
  )
  return held.flat()
}

/** The balances of customers that are below zero, of which there are none. */
export const customersBelowZero = async (t: Pick<TestDb, 'db'>) =>
  (await heldBy(t, 'customer')).filter(({ amount }) => amount < 0n)

/** The record of a journal that has none, in a test of the ledger alone. */
export const aboutOf = ({ reference }: Journal): RecordRef => ({
  type: 'transfer',
  id: reference,
})

/** post() for such journals. They are all about the record of the first. */
export const postJournals = (tx: Tx, ...journals: readonly Journal[]) =>
  post(tx, aboutOf(journals[0]), ...journals)

/** What the tests of the ledger do over and over, on the database of `t`. */
export function ledgerActions(t: () => Pick<TestDb, 'db'>) {
  /** Posts one journal in a transaction of its own. */
  const postOne = async (journal: Journal) =>
    (await withTx(t().db, (tx) => postJournals(tx, journal)))[0]

  return {
    postOne,

    /** A new customer with a ledger account and, if asked, settled dollars. */
    async newCustomer(usd = 0n) {
      const customerId = randomUUID()
      await openCustomerAccount(t().db, customerId)
      if (usd > 0n) {
        const funding = { transferId: randomUUID(), customerId, amount: usd }
        await postOne(depositInitiated(funding))
        await postOne(depositSettled(funding))
      }
      return { customerId, code: customerAccountCode(customerId) }
    },

    /** The balances of an account that are not zero, by asset and bucket. */
    snapshot: async (code: string) =>
      Object.fromEntries(
        (await balances(t().db, code))
          .filter((row) => row.amount !== 0n)
          .map((row) => [`${row.asset}|${row.bucket}`, row.amount])
      ),

    async count(table: typeof ledgerJournals | typeof ledgerEntries) {
      const [row] = await t()
        .db.select({ n: sql<number>`count(*)::int` })
        .from(table)
      return row.n
    },
  }
}
