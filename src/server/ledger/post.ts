import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import { balanceDelta } from '~domain/ledger/accounts'
import { buildJournal, type Journal } from '~domain/ledger/journal'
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

export type PostedJournal = typeof ledgerJournals.$inferSelect

export interface PostResult {
  journal: PostedJournal
  /** True when the journal was already there and nothing changed. */
  replayed: boolean
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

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
 * Posts a journal: writes it with its entries and moves the balances,
 * all in the caller's transaction.
 *
 * Posting is idempotent. A journal whose uniq_hash is already stored is
 * returned as it was first posted, with `replayed: true`, and no balance
 * moves. Two transactions that post the same journal at once resolve to
 * one writer: the second waits on the unique index, then replays.
 *
 * Balance rows are locked with SELECT ... FOR UPDATE in one fixed order
 * (account, asset, bucket), so journals that touch the same rows queue
 * up instead of deadlocking.
 *
 * It runs inside a savepoint. When it throws, everything it wrote is
 * undone and the caller's transaction is still usable, for example to
 * record why a transfer failed.
 *
 * Expects READ COMMITTED, the Postgres default.
 *
 * @throws UnknownAccountError, InsufficientFundsError, JournalConflictError
 */
export async function post(tx: Tx, input: Journal): Promise<PostResult> {
  // Rebuild rather than trust: a hand-made object could carry a hash
  // that does not match its entries.
  const journal = buildJournal(input)
  if (journal.uniqHash !== input.uniqHash) {
    throw new JournalConflictError(
      'DIFFERENT_ENTRIES',
      'The journal hash does not match its content'
    )
  }
  return tx.transaction((savepoint) => write(savepoint, journal))
}

async function write(tx: Tx, journal: Journal): Promise<PostResult> {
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

  // 1. The journal row. A conflict means it, or something that collides
  //    with it, is already there.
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

  if (!inserted) {
    const existing = await findByHash(tx, journal.uniqHash)
    if (existing) return { journal: existing, replayed: true }
    return explainConflict(tx, journal, reversesJournalId)
  }

  // 2. The accounts the entries name.
  const codes = [...new Set(journal.entries.map((entry) => entry.account))]
  const accounts = new Map<string, LedgerAccount>(
    (await findAccounts(tx, codes)).map((account) => [account.code, account])
  )
  const missing = codes.filter((code) => !accounts.has(code))
  if (missing.length > 0) throw new UnknownAccountError(missing)

  const lines = journal.entries
    .map((entry) => {
      const account = accounts.get(entry.account)!
      return {
        entry,
        account,
        delta: balanceDelta(entry, account.normalSide),
      }
    })
    .sort(
      (a, b) =>
        compareText(a.account.id, b.account.id) ||
        compareText(a.entry.asset, b.entry.asset) ||
        compareText(a.entry.bucket, b.entry.bucket)
    )

  // 3. Make sure every balance row exists, then lock them in order.
  await tx
    .insert(ledgerBalances)
    .values(
      lines.map(({ entry, account }) => ({
        accountId: account.id,
        asset: entry.asset,
        bucket: entry.bucket,
        accountKind: account.kind,
        allowNegative: account.allowNegative,
      }))
    )
    .onConflictDoNothing()

  const keys = sql.join(
    lines.map(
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
      `${row.accountId}|${row.asset}|${row.bucket}`,
      row.amount,
    ])
  )

  // 4. Refuse a balance that would go below zero. The CHECK on
  //    ledger_balances would refuse it too; this gives a typed error.
  for (const { entry, account, delta } of lines) {
    const balance =
      current.get(`${account.id}|${entry.asset}|${entry.bucket}`) ?? 0n
    if (balance + delta < 0n && !account.allowNegative) {
      throw new InsufficientFundsError(
        account.code,
        entry.asset,
        entry.bucket,
        balance,
        -delta
      )
    }
  }

  // 5. Move the balances and write the entries.
  const deltas = sql.join(
    lines.map(
      ({ entry, account, delta }) =>
        sql`(${account.id}::uuid, ${entry.asset}, ${entry.bucket}, ${delta.toString()}::numeric)`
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

  await tx.insert(ledgerEntries).values(
    lines.map(({ entry, account }) => ({
      journalId: inserted.id,
      accountId: account.id,
      asset: entry.asset,
      bucket: entry.bucket,
      direction: entry.direction,
      amount: entry.amount,
    }))
  )

  return { journal: inserted, replayed: false }
}
