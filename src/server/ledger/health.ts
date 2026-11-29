import 'server-only'

import { sql } from 'drizzle-orm'

import type { Executor } from '~server/db/client'

export interface LedgerHealth {
  /** True when every list below is empty. */
  ok: boolean
  /** Assets whose entries, over the whole ledger, do not sum to zero. */
  assetImbalances: { asset: string; net: bigint }[]
  /** Journals whose own entries do not balance for an asset. */
  unbalancedJournals: { journalId: string; asset: string; net: bigint }[]
  /** Balance rows that differ from the sum of their entries. */
  balanceMismatches: {
    account: string
    asset: string
    bucket: string
    balance: bigint
    entries: bigint
  }[]
}

// Debits count as positive and credits as negative
const signed = sql`CASE e.direction WHEN 'debit' THEN e.amount ELSE -e.amount END`

/**
 * Checks the ledger against its own history. A healthy ledger returns
 * `ok: true`. Anything else means a write went around post(), and each
 * list says where to look.
 *
 * It reads every entry, so run it from a scheduled job or an ops page,
 * not on a request path.
 */
export async function health(db: Executor): Promise<LedgerHealth> {
  const assets = await db.execute<{ asset: string; net: string }>(sql`
    SELECT e.asset, sum(${signed})::text AS net
      FROM ledger_entries e
     GROUP BY e.asset
    HAVING sum(${signed}) <> 0
     ORDER BY e.asset
  `)

  const journals = await db.execute<{
    journal_id: string
    asset: string
    net: string
  }>(sql`
    SELECT e.journal_id, e.asset, sum(${signed})::text AS net
      FROM ledger_entries e
     GROUP BY e.journal_id, e.asset
    HAVING sum(${signed}) <> 0
     ORDER BY e.journal_id, e.asset
     LIMIT 100
  `)

  const mismatches = await db.execute<{
    account: string
    asset: string
    bucket: string
    balance: string
    entries: string
  }>(sql`
    WITH sums AS (
      SELECT e.account_id, e.asset, e.bucket,
             sum(CASE WHEN e.direction = a.normal_side
                      THEN e.amount ELSE -e.amount END) AS total
        FROM ledger_entries e
        JOIN ledger_accounts a ON a.id = e.account_id
       GROUP BY e.account_id, e.asset, e.bucket
    )
    SELECT a.code AS account,
           coalesce(b.asset, s.asset) AS asset,
           coalesce(b.bucket, s.bucket) AS bucket,
           coalesce(b.amount, 0)::text AS balance,
           coalesce(s.total, 0)::text AS entries
      FROM ledger_balances b
      FULL OUTER JOIN sums s
        ON s.account_id = b.account_id
       AND s.asset = b.asset
       AND s.bucket = b.bucket
      JOIN ledger_accounts a ON a.id = coalesce(b.account_id, s.account_id)
     WHERE coalesce(b.amount, 0) <> coalesce(s.total, 0)
     ORDER BY a.code, 2, 3
     LIMIT 100
  `)

  const result = {
    assetImbalances: assets.rows.map((row) => ({
      asset: row.asset,
      net: BigInt(row.net),
    })),
    unbalancedJournals: journals.rows.map((row) => ({
      journalId: row.journal_id,
      asset: row.asset,
      net: BigInt(row.net),
    })),
    balanceMismatches: mismatches.rows.map((row) => ({
      account: row.account,
      asset: row.asset,
      bucket: row.bucket,
      balance: BigInt(row.balance),
      entries: BigInt(row.entries),
    })),
  }

  return {
    ok:
      result.assetImbalances.length === 0 &&
      result.unbalancedJournals.length === 0 &&
      result.balanceMismatches.length === 0,
    ...result,
  }
}
