import 'server-only'

import { asc, eq } from 'drizzle-orm'

import type { Bucket } from '~domain/ledger/buckets'
import type { AssetCode } from '~domain/money/assets'
import type { Executor } from '~server/db/client'
import { ledgerAccounts, ledgerBalances } from '~server/db/schema'

export interface Balance {
  asset: AssetCode
  bucket: Bucket
  /** Minor units, on the account's normal side. */
  amount: bigint
}

/**
 * Every balance row of an account, by its code. Buckets the account
 * never used have no row, and a row can be zero.
 */
export async function balances(
  db: Executor,
  accountCode: string
): Promise<Balance[]> {
  const rows = await db
    .select({
      asset: ledgerBalances.asset,
      bucket: ledgerBalances.bucket,
      amount: ledgerBalances.amount,
    })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(eq(ledgerAccounts.code, accountCode))
    .orderBy(asc(ledgerBalances.asset), asc(ledgerBalances.bucket))
  return rows as Balance[]
}

/** One balance. Zero when the account never used that bucket. */
export async function balanceOf(
  db: Executor,
  accountCode: string,
  asset: AssetCode,
  bucket: Bucket
): Promise<bigint> {
  const all = await balances(db, accountCode)
  return (
    all.find((row) => row.asset === asset && row.bucket === bucket)?.amount ??
    0n
  )
}
