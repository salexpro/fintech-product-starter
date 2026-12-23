import 'server-only'

import type { Bucket } from '~domain/ledger/buckets'
import type { AssetCode } from '~domain/money/assets'
import type { Executor } from '~server/db/client'

import { ledger } from './store'

export const { balances, customerBalances } = ledger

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
