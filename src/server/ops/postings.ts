import 'server-only'

import { asc, eq, inArray } from 'drizzle-orm'

import type { AccountKind, Direction } from '~domain/ledger/accounts'
import { BUCKET_LABELS, type Bucket } from '~domain/ledger/buckets'
import { formatDecimal } from '~domain/money/decimal'
import type { Executor } from '~server/db/client'
import {
  assets,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'

/** One line of a journal, in words for staff. */
export interface PostingEntry {
  account: {
    /** cust:<customer id> or plat:<name>. */
    code: string
    /** What the account holds, such as "Cash at the partner bank". */
    name: string
    kind: AccountKind
    /** The customer whose account it is, or null for the platform's. */
    customerId: string | null
  }
  bucket: { code: Bucket; name: string }
  asset: string
  /** A decimal string with every decimal of the asset, never a number. */
  amount: string
  side: Direction
}

/** One journal and its lines, in the order they were written. */
export interface Posting {
  id: string
  /** What happened, such as `deposit.settled`. */
  kind: string
  /** The record it happened to: a transfer, an order, a fill. */
  reference: string
  /** When, as an ISO time. */
  postedAt: string
  memo: string | null
  /** The journal this one undoes, for a `.reverted` kind. */
  reversesJournalId: string | null
  entries: PostingEntry[]
}

/**
 * References per query. A record can have any number, such as an order
 * with many fills, so a longer list is read in parts and put back in
 * one order.
 */
const REFERENCES_PER_QUERY = 200

const CUSTOMER_PREFIX = 'cust:'

const SIDE_ORDER: Record<Direction, number> = { debit: 0, credit: 1 }

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The ledger journals whose reference is one of these: a transfer, an
 * order and its fills, a conversion. Each comes with its entries, the
 * account and bucket in words, the amount as a decimal string of its
 * asset's scale, and the side. It takes any number of references.
 *
 * Journals come in the order they were posted, which is the order of
 * their entries. Two journals posted in one transaction share a time,
 * and keep their order. A revert has the reference of what it undoes,
 * so it comes with it. Within a journal the debits come first, then the
 * credits, each by account code, asset and bucket.
 *
 * It reads the ledger's own tables and changes nothing.
 */
export async function postingsFor(
  db: Executor,
  references: readonly string[]
): Promise<Posting[]> {
  const wanted = [...new Set(references)]
  if (wanted.length === 0) return []

  const parts: string[][] = []
  for (let start = 0; start < wanted.length; start += REFERENCES_PER_QUERY) {
    parts.push(wanted.slice(start, start + REFERENCES_PER_QUERY))
  }
  // One after the other, in the caller's executor: a transaction runs
  // one query at a time
  const rows: Awaited<ReturnType<typeof entriesOf>> = []
  for (const part of parts) rows.push(...(await entriesOf(db, part)))
  // The parts are read apart, so the order of posting is made again
  if (parts.length > 1) {
    rows.sort((a, b) => (a.entryId < b.entryId ? -1 : 1))
  }

  const journals = new Map<string, Posting>()
  for (const row of rows) {
    let journal = journals.get(row.journalId)
    if (!journal) {
      journal = {
        id: row.journalId,
        kind: row.kind,
        reference: row.reference,
        postedAt: row.postedAt.toISOString(),
        memo: row.memo,
        reversesJournalId: row.reversesJournalId,
        entries: [],
      }
      journals.set(row.journalId, journal)
    }
    journal.entries.push({
      account: {
        code: row.accountCode,
        name: row.accountName,
        kind: row.accountKind,
        customerId: row.accountCode.startsWith(CUSTOMER_PREFIX)
          ? row.accountCode.slice(CUSTOMER_PREFIX.length)
          : null,
      },
      bucket: { code: row.bucket, name: BUCKET_LABELS[row.bucket] },
      asset: row.asset,
      amount: formatDecimal(row.amount, row.scale),
      side: row.side,
    })
  }
  // Debits first, then credits, as a journal is written by hand. Within
  // a side, by account code, asset and bucket, the order the ledger
  // hashes a journal in. The order the rows were written in follows the
  // account ids, which are random, so it is not used.
  for (const journal of journals.values()) {
    journal.entries.sort(
      (a, b) =>
        SIDE_ORDER[a.side] - SIDE_ORDER[b.side] ||
        compareText(a.account.code, b.account.code) ||
        compareText(a.asset, b.asset) ||
        compareText(a.bucket.code, b.bucket.code)
    )
  }
  return [...journals.values()]
}

/** The entries of the journals with these references, in posting order. */
function entriesOf(db: Executor, references: string[]) {
  return db
    .select({
      entryId: ledgerEntries.id,
      journalId: ledgerJournals.id,
      kind: ledgerJournals.kind,
      reference: ledgerJournals.reference,
      postedAt: ledgerJournals.postedAt,
      memo: ledgerJournals.memo,
      reversesJournalId: ledgerJournals.reversesJournalId,
      accountCode: ledgerAccounts.code,
      accountName: ledgerAccounts.name,
      accountKind: ledgerAccounts.kind,
      bucket: ledgerEntries.bucket,
      asset: ledgerEntries.asset,
      scale: assets.scale,
      amount: ledgerEntries.amount,
      side: ledgerEntries.direction,
    })
    .from(ledgerEntries)
    .innerJoin(ledgerJournals, eq(ledgerJournals.id, ledgerEntries.journalId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .innerJoin(assets, eq(assets.code, ledgerEntries.asset))
    .where(inArray(ledgerJournals.reference, references))
    .orderBy(asc(ledgerEntries.id))
}
