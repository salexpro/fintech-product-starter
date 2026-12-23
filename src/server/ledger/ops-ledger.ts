import 'server-only'

import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import { BUCKET_LABELS, isBucket } from '~domain/ledger/buckets'
import { formatDecimal } from '~domain/money/decimal'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { Executor } from '~server/db/client'
import {
  assets,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'
import type {
  journalSchema,
  journalSummarySchema,
  ledgerHealthSchema,
} from '~server/http/contracts/ops-system'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { journalNotAboutViewer } from '~server/ops/own-records'
import { postingsFor } from '~server/ops/postings'

import { isInTigerBeetle } from './choice'
import { openDifferences } from './differences'
import { health } from './health'

/**
 * What the ops console reads of the ledger, for the routes under
 * /api/ops/v1/ledger. It only reads: the ledger is changed by post()
 * alone. Amounts leave as decimal strings of their asset's scale.
 *
 * A journal with an entry on the person asking's own account is left
 * out of the list, and its page answers 404 (journalNotAboutViewer).
 * health() reads the whole ledger and stays as it is.
 */

export type LedgerHealthBody = z.input<typeof ledgerHealthSchema>
export type JournalSummaryBody = z.input<typeof journalSummarySchema>
export type JournalBody = z.input<typeof journalSchema>

export const JOURNAL_PAGE_SIZE = 25

/** The decimals of each asset, by code. */
async function scalesOf(
  db: Executor,
  codes: readonly string[]
): Promise<Map<string, number>> {
  const unique = [...new Set(codes)]
  if (unique.length === 0) return new Map()
  const rows = await db
    .select({ code: assets.code, scale: assets.scale })
    .from(assets)
    .where(inArray(assets.code, unique))
  return new Map(rows.map((row) => [row.code, row.scale]))
}

/**
 * The most journals and balances health() lists of each kind. A full
 * list may have left some out, so it is counted as "at least".
 */
export const HEALTH_LIST_LIMIT = 100

/** "1 journal does", "at least 100 journals do". */
const counted = (count: number, one: string, many: string, capped: boolean) =>
  `${capped && count >= HEALTH_LIST_LIMIT ? 'at least ' : ''}${count} ${count === 1 ? one : many}`

/** "A", "A and B", "A, B and C". */
const andList = (items: readonly string[]) =>
  items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/**
 * What health() found, in a sentence, from how long each of its lists
 * is. Every asset is listed, so that count is exact. The journals and
 * the balances stop at HEALTH_LIST_LIMIT.
 *
 * `differences` is how many journals TigerBeetle and Postgres do not agree
 * on, with the ledger in TigerBeetle. Left out, it is in Postgres.
 */
export function healthSummary(
  counts: {
    assetImbalances: number
    unbalancedJournals: number
    balanceMismatches: number
  },
  differences?: number
): string {
  const isTigerBeetle = differences !== undefined
  const problems = [
    counts.assetImbalances > 0 &&
      `${counted(counts.assetImbalances, 'asset does', 'assets do', false)} not balance`,
    counts.unbalancedJournals > 0 &&
      `${counted(counts.unbalancedJournals, 'journal does', 'journals do', true)} not balance`,
    counts.balanceMismatches > 0 &&
      `${
        isTigerBeetle
          ? counted(
              counts.balanceMismatches,
              'balance in TigerBeetle disagrees',
              'balances in TigerBeetle disagree',
              true
            )
          : counted(
              counts.balanceMismatches,
              'cached balance disagrees',
              'cached balances disagree',
              true
            )
      } with the entries`,
    isTigerBeetle &&
      differences > 0 &&
      `${counted(differences, 'journal is', 'journals are', false)} not the same in TigerBeetle and Postgres`,
  ].filter((problem): problem is string => Boolean(problem))
  if (problems.length === 0) {
    return `The ledger balances, and every ${isTigerBeetle ? 'balance in TigerBeetle' : 'cached balance'} agrees with its entries.`
  }
  const cause =
    !isTigerBeetle ||
    counts.assetImbalances > 0 ||
    counts.unbalancedJournals > 0
      ? 'Something wrote to the ledger tables without posting a journal. Find it before anything else.'
      : differences > 0
        ? 'What to do about each journal is below.'
        : 'A request or an event was most likely lost on its way. Background work looks for its journals, and lists them below.'
  return `The ledger does not agree with itself: ${andList(problems)}. ${cause}`
}

/**
 * What health() finds, in words: whether the ledger balances, and each
 * balance the cache holds that its entries disagree with. A healthy
 * ledger has three empty lists.
 *
 * With the ledger in TigerBeetle the balances are those it holds, and next to
 * them is what the last comparison with Postgres found (./differences).
 */
export async function ledgerHealthView(
  db: Executor,
  now: Date
): Promise<LedgerHealthBody> {
  const report = await health(db)
  const comparison = isInTigerBeetle()
    ? await openDifferences(db, now)
    : undefined
  const differences = comparison?.groups.reduce(
    (sum, group) => sum + group.count,
    0
  )
  const scales = await scalesOf(db, [
    ...report.assetImbalances.map((row) => row.asset),
    ...report.unbalancedJournals.map((row) => row.asset),
    ...report.balanceMismatches.map((row) => row.asset),
  ])
  const amount = (units: bigint, asset: string) =>
    formatDecimal(units, scales.get(asset) ?? 0)

  const codes = [...new Set(report.balanceMismatches.map((row) => row.account))]
  const accounts =
    codes.length === 0
      ? []
      : await db
          .select({ code: ledgerAccounts.code, name: ledgerAccounts.name })
          .from(ledgerAccounts)
          .where(inArray(ledgerAccounts.code, codes))
  const names = new Map(accounts.map((row) => [row.code, row.name]))

  return {
    balanced: report.ok && !differences,
    summary: healthSummary(
      {
        assetImbalances: report.assetImbalances.length,
        unbalancedJournals: report.unbalancedJournals.length,
        balanceMismatches: report.balanceMismatches.length,
      },
      differences
    ),
    assetImbalances: report.assetImbalances.map((row) => ({
      asset: row.asset,
      net: amount(row.net, row.asset),
    })),
    unbalancedJournals: report.unbalancedJournals.map((row) => ({
      journalId: row.journalId,
      asset: row.asset,
      net: amount(row.net, row.asset),
    })),
    balanceMismatches: report.balanceMismatches.map((row) => {
      const bucket = isBucket(row.bucket) ? row.bucket : 'available'
      const cached = amount(row.balance, row.asset)
      const entries = amount(row.entries, row.asset)
      return {
        account: { code: row.account, name: names.get(row.account) ?? '' },
        asset: row.asset,
        bucket: { code: bucket, name: BUCKET_LABELS[bucket] },
        cached,
        entries,
        description: `${comparison ? 'TigerBeetle' : 'The cache'} says ${row.account} holds ${cached} ${row.asset} in ${BUCKET_LABELS[bucket]}, and its entries add up to ${entries} ${row.asset}.`,
      }
    }),
    ...(comparison && {
      tigerBeetle: {
        comparedAt: comparison.comparedAt?.toISOString() ?? null,
        differences: comparison.groups.map((group) => ({
          ...group,
          journals: group.journals.map((journal) => ({
            ...journal,
            foundAt: journal.foundAt.toISOString(),
          })),
        })),
      },
    }),
  }
}

// The list

const JOURNAL_LIST = 'journals'

export interface JournalListFilters {
  /** One kind with its reverts, or the first word of a kind. */
  kind?: string
  reference?: string
  /** An account code: journals with an entry on it. */
  account?: string
}

/** The cursor, or null for one this server did not write for the list. */
export function decodeJournalCursor(text: string) {
  return decodeCursor(text, JOURNAL_LIST)
}

// Postgres keeps microseconds and a cursor milliseconds, so the list
// is ordered by the time as the cursor holds it
const postedAtMs = sql`date_trunc('milliseconds', ${ledgerJournals.postedAt})`

/**
 * One page of journals, newest first. The cursor is the posting time
 * and the id of the page's last journal.
 */
export async function listJournals(
  db: Executor,
  input: JournalListFilters & {
    cursor: { at: Date; id: string } | null
    limit: number
    /** The person asking. Journals on their own account are left out. */
    viewerId: string
  }
): Promise<{ journals: JournalSummaryBody[]; nextCursor: string | null }> {
  const j = ledgerJournals
  const conditions: SQL[] = [journalNotAboutViewer(input.viewerId)]
  if (input.kind) {
    // starts_with, not LIKE: an underscore in a kind is not a wildcard
    conditions.push(
      or(
        eq(j.kind, input.kind),
        sql`starts_with(${j.kind}, ${`${input.kind}.`})`
      )!
    )
  }
  if (input.reference) conditions.push(eq(j.reference, input.reference))
  if (input.account) {
    conditions.push(sql`exists (
      select 1 from ${ledgerEntries}
        join ${ledgerAccounts} on ${ledgerAccounts.id} = ${ledgerEntries.accountId}
       where ${ledgerEntries.journalId} = ${j.id}
         and ${ledgerAccounts.code} = ${input.account})`)
  }
  if (input.cursor) {
    conditions.push(
      sql`(${postedAtMs}, ${j.id}) < (${input.cursor.at.toISOString()}::timestamptz, ${input.cursor.id}::uuid)`
    )
  }

  const rows = await db
    .select()
    .from(j)
    .where(and(...conditions))
    .orderBy(desc(postedAtMs), desc(j.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)

  // What each journal moved, per asset: its largest posting. A journal
  // can post one amount to two pairs of accounts, as a settled deposit
  // does, and the sum of its debits would count that amount twice.
  const totals =
    page.length === 0
      ? []
      : await db
          .select({
            journalId: ledgerEntries.journalId,
            asset: ledgerEntries.asset,
            scale: assets.scale,
            amount: sql<string>`max(${ledgerEntries.amount})::text`,
          })
          .from(ledgerEntries)
          .innerJoin(assets, eq(assets.code, ledgerEntries.asset))
          .where(
            and(
              inArray(
                ledgerEntries.journalId,
                page.map((journal) => journal.id)
              ),
              eq(ledgerEntries.direction, 'debit')
            )
          )
          .groupBy(ledgerEntries.journalId, ledgerEntries.asset, assets.scale)
          .orderBy(ledgerEntries.asset)

  const last = page.at(-1)
  return {
    journals: page.map((journal) => ({
      id: journal.id,
      kind: journal.kind,
      reference: journal.reference,
      postedAt: journal.postedAt.toISOString(),
      memo: journal.memo,
      reversesJournalId: journal.reversesJournalId,
      amounts: totals
        .filter((total) => total.journalId === journal.id)
        .map((total) => ({
          asset: total.asset,
          amount: formatDecimal(BigInt(total.amount), total.scale),
        })),
    })),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor({ at: last.postedAt, id: last.id }, JOURNAL_LIST)
        : null,
  }
}

// One journal

/**
 * A journal with its entries, the account and bucket of each in words,
 * and the journal that undid it, if any. 404 for one with an entry on
 * the person asking's own account, as for an id that names nothing.
 */
export async function journalView(
  db: Executor,
  journalId: string,
  viewerId: string
): Promise<JournalBody> {
  const [journal] = await db
    .select({ reference: ledgerJournals.reference })
    .from(ledgerJournals)
    .where(
      and(eq(ledgerJournals.id, journalId), journalNotAboutViewer(viewerId))
    )
  if (!journal) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no journal with this id.',
    })
  }

  const posting = (await postingsFor(db, [journal.reference])).find(
    (candidate) => candidate.id === journalId
  )
  // A journal has at least two entries: a deferred trigger checks it
  if (!posting) throw new Error(`Journal ${journalId} has no entries`)

  const [reversal] = await db
    .select({ id: ledgerJournals.id })
    .from(ledgerJournals)
    .where(eq(ledgerJournals.reversesJournalId, journalId))
  return { ...posting, reversedBy: reversal?.id ?? null }
}
