import { randomUUID } from 'node:crypto'

import { sql } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import type { Journal } from '~domain/ledger/journal'
import { depositInitiated, depositSettled } from '~domain/ledger/templates'
import { withTx, type Tx } from '~server/db/client'
import type { ledgerEntries, ledgerJournals } from '~server/db/schema'
import {
  balances,
  openCustomerAccount,
  post,
  type RecordRef,
} from '~server/ledger'

import type { TestDb } from './test-db'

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
