import 'server-only'

import { sql } from 'drizzle-orm'

import type { Db, Executor } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'

import type { LedgerPort } from '../port'
import { healthOf, registerHealth } from '../register'

// Every check sees the same ledger, so a journal posted in between cannot
// look like a mismatch. Inside a transaction it is that one's view, and
// what is passed is a savepoint of it
export const health: LedgerPort['health'] = (db) =>
  readSnapshot(db as Db, async (tx) =>
    healthOf({
      ...(await registerHealth(tx)),
      balanceMismatches: await balanceMismatches(tx),
    })
  )

/** Balance rows that differ from the sum of their entries. */
async function balanceMismatches(db: Executor) {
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

  return mismatches.rows.map((row) => ({
    account: row.account,
    asset: row.asset,
    bucket: row.bucket,
    balance: BigInt(row.balance),
    entries: BigInt(row.entries),
  }))
}
