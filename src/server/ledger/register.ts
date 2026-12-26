import 'server-only'

import { and, eq, inArray, sql } from 'drizzle-orm'

import { buildJournal, type Entry, type Journal } from '~domain/ledger/journal'
import type { Executor, Tx } from '~server/db/client'
import { ledgerEntries, ledgerJournals } from '~server/db/schema'

import { findAccounts, type LedgerAccount } from './accounts'
import { JournalConflictError, UnknownAccountError } from './errors'
import type { LedgerHealth, PostedJournal, PostResult } from './port'

/**
 * The register: the journals and their entries, in Postgres. Both stores
 * write it here, in the caller's transaction. What differs is where the
 * balances are.
 */

/**
 * How many entries one INSERT takes. A statement holds at most 65,535
 * parameters and an entry is six of them, and a broker can report
 * thousands of fills at once.
 */
const ENTRIES_PER_INSERT = 5_000

/** An entry of a new journal, and the account it is on. */
export interface Line {
  journalId: string
  entry: Entry
  account: LedgerAccount
}

/**
 * The journals of a call, built again. Rebuild rather than trust: a
 * hand-made object could carry a hash that does not match its entries.
 */
export const rebuilt = (inputs: readonly Journal[]): Journal[] =>
  inputs.map((input) => {
    const journal = buildJournal(input)
    if (journal.uniqHash !== input.uniqHash) {
      throw new JournalConflictError(
        'DIFFERENT_ENTRIES',
        'The journal hash does not match its content'
      )
    }
    return journal
  })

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

/** Writes the row of a journal, or finds the one that is there already. */
export async function insertJournal(
  tx: Tx,
  journal: Journal
): Promise<PostResult> {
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

/** Those of these journals that are in the register, in the order given. */
export async function registered(
  tx: Tx,
  journals: readonly Journal[]
): Promise<Journal[]> {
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

/** The accounts the entries name, by code. */
export async function accountsOf(
  tx: Tx,
  entries: readonly Entry[]
): Promise<Map<string, LedgerAccount>> {
  const codes = [...new Set(entries.map((entry) => entry.account))]
  const accounts = new Map<string, LedgerAccount>(
    (await findAccounts(tx, codes)).map((account) => [account.code, account])
  )
  const missing = codes.filter((code) => !accounts.has(code))
  if (missing.length > 0) throw new UnknownAccountError(missing)
  return accounts
}

export async function insertEntries(tx: Tx, lines: readonly Line[]) {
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
}

// Debits count as positive and credits as negative
const signed = sql`CASE e.direction WHEN 'debit' THEN e.amount ELSE -e.amount END`

/** What health() finds in the entries alone, whatever store it is. */
export async function registerHealth(
  db: Executor
): Promise<Pick<LedgerHealth, 'assetImbalances' | 'unbalancedJournals'>> {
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

  return {
    assetImbalances: assets.rows.map((row) => ({
      asset: row.asset,
      net: BigInt(row.net),
    })),
    unbalancedJournals: journals.rows.map((row) => ({
      journalId: row.journal_id,
      asset: row.asset,
      net: BigInt(row.net),
    })),
  }
}

export const healthOf = (found: Omit<LedgerHealth, 'ok'>): LedgerHealth => ({
  ok:
    found.assetImbalances.length === 0 &&
    found.unbalancedJournals.length === 0 &&
    found.balanceMismatches.length === 0,
  ...found,
})
