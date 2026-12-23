import 'server-only'

import { and, inArray, sql } from 'drizzle-orm'

import { balanceDelta } from '~domain/ledger/accounts'
import type { Entry, Journal } from '~domain/ledger/journal'
import type { Tx } from '~server/db/client'
import { ledgerBalances, ledgerJournals } from '~server/db/schema'

import { InsufficientFundsError } from '../errors'
import type { LedgerPort, PostResult } from '../port'
import {
  accountsOf,
  insertEntries,
  insertJournal,
  rebuilt,
  type Line as RegisterLine,
} from '../register'

/** An entry of a new journal, and the balance row it moves. */
interface Line extends RegisterLine {
  /** Names the balance row. */
  key: string
  delta: bigint
}

const keyOf = (accountId: string, asset: string, bucket: string) =>
  `${accountId}|${asset}|${bucket}`

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The one order balance rows are written and locked in. */
const byBalanceRow = (a: Line, b: Line) =>
  compareText(a.account.id, b.account.id) ||
  compareText(a.entry.asset, b.entry.asset) ||
  compareText(a.entry.bucket, b.entry.bucket)

/**
 * Posts the journals of one commit point: writes each with its entries
 * and moves the balances, all in the caller's transaction.
 *
 * Posting is idempotent. A journal whose uniq_hash is already stored is
 * returned as it was first posted, with `replayed: true`, and no balance
 * moves. Two transactions that post the same journal at once resolve to
 * one writer: the second waits on the unique index, then replays.
 *
 * The balance rows of all the journals are locked at once, with
 * SELECT ... FOR UPDATE in one fixed order (account, asset, bucket), and
 * only when no journal row is left to wait for. So transactions that
 * touch the same rows queue up instead of deadlocking, as long as each
 * posts once. One that posts twice waits for its second set of rows
 * while it holds the first, and can deadlock.
 *
 * It runs inside a savepoint. When it throws, everything it wrote is
 * undone, for every journal of the call, and the caller's transaction is
 * still usable, for example to record why a transfer failed.
 *
 * Expects READ COMMITTED, the Postgres default.
 *
 * @throws UnknownAccountError, InsufficientFundsError, JournalConflictError
 */
export const post: LedgerPort['post'] = async (tx, ...inputs) => {
  const journals = rebuilt(inputs)
  if (journals.length === 0) return []
  return tx.transaction((savepoint) => write(savepoint, journals))
}

async function write(
  tx: Tx,
  journals: readonly Journal[]
): Promise<PostResult[]> {
  // 1. The journal rows. One that was there already moves nothing.
  const results: PostResult[] = []
  const added: { id: string; entries: readonly Entry[] }[] = []
  for (const journal of journals) {
    const result = await insertJournal(tx, journal)
    results.push(result)
    if (!result.replayed) {
      added.push({ id: result.journal.id, entries: journal.entries })
    }
  }
  if (added.length === 0) return results

  // 2. The accounts the entries name.
  const accounts = await accountsOf(
    tx,
    added.flatMap(({ entries }) => entries)
  )

  // Every entry with the balance row it moves, journal by journal
  const lines = added.flatMap(({ id, entries }) =>
    entries
      .map((entry): Line => {
        const account = accounts.get(entry.account)!
        return {
          journalId: id,
          entry,
          account,
          key: keyOf(account.id, entry.asset, entry.bucket),
          delta: balanceDelta(entry, account.normalSide),
        }
      })
      .sort(byBalanceRow)
  )
  // The balance rows, each once however many journals move it
  const rows = [
    ...new Map(lines.map((line) => [line.key, line])).values(),
  ].sort(byBalanceRow)

  // 3. Make sure every balance row exists, then lock them in order.
  await tx
    .insert(ledgerBalances)
    .values(
      rows.map(({ entry, account }) => ({
        accountId: account.id,
        asset: entry.asset,
        bucket: entry.bucket,
        accountKind: account.kind,
        allowNegative: account.allowNegative,
      }))
    )
    .onConflictDoNothing()

  const keys = sql.join(
    rows.map(
      ({ entry, account }) =>
        sql`(${account.id}::uuid, ${entry.asset}, ${entry.bucket})`
    ),
    sql`, `
  )
  const locked = await tx
    .select({
      accountId: ledgerBalances.accountId,
      asset: ledgerBalances.asset,
      bucket: ledgerBalances.bucket,
      amount: ledgerBalances.amount,
    })
    .from(ledgerBalances)
    .where(
      sql`(${ledgerBalances.accountId}, ${ledgerBalances.asset}, ${ledgerBalances.bucket}) in (${keys})`
    )
    .orderBy(
      ledgerBalances.accountId,
      ledgerBalances.asset,
      ledgerBalances.bucket
    )
    .for('update')

  const current = new Map(
    locked.map((row) => [
      keyOf(row.accountId, row.asset, row.bucket),
      row.amount,
    ])
  )

  // 4. Refuse a balance that would go below zero, at any journal along
  //    the way. The CHECK on ledger_balances would refuse one that ends
  //    there too; this gives a typed error.
  const moved = new Map<string, bigint>()
  for (const { key, entry, account, delta } of lines) {
    const before = moved.get(key) ?? 0n
    const balance = (current.get(key) ?? 0n) + before
    if (balance + delta < 0n && !account.allowNegative) {
      throw new InsufficientFundsError(
        account.code,
        entry.asset,
        entry.bucket,
        balance,
        -delta
      )
    }
    moved.set(key, before + delta)
  }

  // 5. Move the balances and write the entries.
  const deltas = sql.join(
    rows.map(
      ({ key, entry, account }) =>
        sql`(${account.id}::uuid, ${entry.asset}, ${entry.bucket}, ${moved.get(key)!.toString()}::numeric)`
    ),
    sql`, `
  )
  await tx.execute(sql`
    UPDATE ${ledgerBalances} AS b
       SET amount = b.amount + v.delta,
           updated_at = now()
      FROM (VALUES ${deltas}) AS v (account_id, asset, bucket, delta)
     WHERE b.account_id = v.account_id
       AND b.asset = v.asset
       AND b.bucket = v.bucket
  `)

  await insertEntries(tx, lines)

  return results
}

export const posted: LedgerPort['posted'] = async (tx, ...journals) => {
  if (journals.length === 0) return []
  const rows = await tx
    .select({ kind: ledgerJournals.kind, reference: ledgerJournals.reference })
    .from(ledgerJournals)
    .where(
      and(
        inArray(
          ledgerJournals.reference,
          journals.map((journal) => journal.reference)
        ),
        inArray(
          ledgerJournals.kind,
          journals.map((journal) => journal.kind)
        )
      )
    )
  return journals.filter((journal) =>
    rows.some(
      (row) => row.kind === journal.kind && row.reference === journal.reference
    )
  )
}
