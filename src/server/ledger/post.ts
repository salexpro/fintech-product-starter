import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import { balanceDelta } from '~domain/ledger/accounts'
import { buildJournal, type Entry, type Journal } from '~domain/ledger/journal'
import type { Tx } from '~server/db/client'
import {
  ledgerBalances,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'

import { findAccounts, type LedgerAccount } from './accounts'
import {
  InsufficientFundsError,
  JournalConflictError,
  UnknownAccountError,
} from './errors'
import type { LedgerPort, PostedJournal, PostResult } from './port'

/**
 * How many entries one INSERT takes. A statement holds at most 65,535
 * parameters and an entry is six of them, and a broker can report
 * thousands of fills at once.
 */
const ENTRIES_PER_INSERT = 5_000

/** An entry of a new journal, and the balance row it moves. */
interface Line {
  journalId: string
  entry: Entry
  account: LedgerAccount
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

async function findByHash(tx: Tx, uniqHash: string) {
  const [row] = await tx
    .select()
    .from(ledgerJournals)
    .where(eq(ledgerJournals.uniqHash, uniqHash))
  return row as PostedJournal | undefined
}

/** Why an insert that hit a unique constraint was not a plain replay. */
async function explainConflict(
  tx: Tx,
  journal: Journal,
  reversesJournalId: string | null
): Promise<never> {
  const [sameEvent] = await tx
    .select({ id: ledgerJournals.id })
    .from(ledgerJournals)
    .where(
      and(
        eq(ledgerJournals.kind, journal.kind),
        eq(ledgerJournals.reference, journal.reference)
      )
    )
  if (sameEvent) {
    throw new JournalConflictError(
      'DIFFERENT_ENTRIES',
      `A ${journal.kind} journal for ${journal.reference} exists with other entries`
    )
  }
  if (reversesJournalId) {
    throw new JournalConflictError(
      'ALREADY_REVERSED',
      `The journal that ${journal.kind} for ${journal.reference} undoes was already reversed`
    )
  }
  throw new Error('Journal insert conflicted with no matching row')
}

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
  // Rebuild rather than trust: a hand-made object could carry a hash
  // that does not match its entries.
  const journals = inputs.map((input) => {
    const journal = buildJournal(input)
    if (journal.uniqHash !== input.uniqHash) {
      throw new JournalConflictError(
        'DIFFERENT_ENTRIES',
        'The journal hash does not match its content'
      )
    }
    return journal
  })
  if (journals.length === 0) return []
  return tx.transaction((savepoint) => write(savepoint, journals))
}

/** Writes the row of a journal, or finds the one that is there already. */
async function insertJournal(tx: Tx, journal: Journal): Promise<PostResult> {
  let reversesJournalId: string | null = null
  if (journal.reverses) {
    const original = await findByHash(tx, journal.reverses)
    if (!original) {
      throw new JournalConflictError(
        'NOT_POSTED',
        `Cannot reverse a journal that was never posted (${journal.kind} for ${journal.reference})`
      )
    }
    reversesJournalId = original.id
  }

  // A conflict means it, or something that collides with it, is already
  // there
  const [inserted] = await tx
    .insert(ledgerJournals)
    .values({
      kind: journal.kind,
      reference: journal.reference,
      uniqHash: journal.uniqHash,
      reversesJournalId,
      memo: journal.memo ?? null,
    })
    .onConflictDoNothing()
    .returning()

  if (inserted) return { journal: inserted, replayed: false }
  const existing = await findByHash(tx, journal.uniqHash)
  if (existing) return { journal: existing, replayed: true }
  return explainConflict(tx, journal, reversesJournalId)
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
  const codes = [
    ...new Set(
      added.flatMap(({ entries }) => entries.map((entry) => entry.account))
    ),
  ]
  const accounts = new Map<string, LedgerAccount>(
    (await findAccounts(tx, codes)).map((account) => [account.code, account])
  )
  const missing = codes.filter((code) => !accounts.has(code))
  if (missing.length > 0) throw new UnknownAccountError(missing)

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

  for (let start = 0; start < lines.length; start += ENTRIES_PER_INSERT) {
    await tx.insert(ledgerEntries).values(
      lines
        .slice(start, start + ENTRIES_PER_INSERT)
        .map(({ journalId, entry, account }) => ({
          journalId,
          accountId: account.id,
          asset: entry.asset,
          bucket: entry.bucket,
          direction: entry.direction,
          amount: entry.amount,
        }))
    )
  }

  return results
}
