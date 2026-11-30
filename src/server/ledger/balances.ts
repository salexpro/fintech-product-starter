import 'server-only'

import { asc, eq } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import type { Bucket } from '~domain/ledger/buckets'
import {
  customerFigures,
  type CustomerFigures,
} from '~domain/ledger/customer-balance'
import {
  ASSET_CODES,
  type AssetCode,
  type AssetKind,
} from '~domain/money/assets'
import type { Executor } from '~server/db/client'
import { assets, ledgerAccounts, ledgerBalances } from '~server/db/schema'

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

/** What a customer holds of one asset, in minor units. */
export interface CustomerBalance extends CustomerFigures {
  asset: {
    code: string
    name: string
    kind: AssetKind
    /** Decimal places of the minor unit the amounts are counted in. */
    scale: number
  }
}

// The order of the asset list: dollars, the stablecoin, then shares
const position = (code: string) => {
  const index = (ASSET_CODES as string[]).indexOf(code)
  return index === -1 ? ASSET_CODES.length : index
}

/**
 * The balances of one customer, one entry per asset: what is
 * available, what is pending and what is locked.
 *
 * Only assets the customer has held are listed. The ledger makes a
 * balance row the first time an entry touches it and never removes
 * one, so an asset that was held and is now empty stays, with zeros.
 * A customer who never held anything gets an empty list.
 */
export async function customerBalances(
  db: Executor,
  customerId: string
): Promise<CustomerBalance[]> {
  const rows = await db
    .select({
      code: assets.code,
      name: assets.name,
      kind: assets.kind,
      scale: assets.scale,
      bucket: ledgerBalances.bucket,
      amount: ledgerBalances.amount,
    })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .innerJoin(assets, eq(assets.code, ledgerBalances.asset))
    .where(eq(ledgerAccounts.code, customerAccountCode(customerId)))

  const byAsset = new Map<string, typeof rows>()
  for (const row of rows) {
    byAsset.set(row.code, [...(byAsset.get(row.code) ?? []), row])
  }

  return [...byAsset.values()]
    .map((buckets) => {
      const [{ code, name, kind, scale }] = buckets
      return { asset: { code, name, kind, scale }, ...customerFigures(buckets) }
    })
    .sort(
      (a, b) =>
        position(a.asset.code) - position(b.asset.code) ||
        a.asset.code.localeCompare(b.asset.code)
    )
}
