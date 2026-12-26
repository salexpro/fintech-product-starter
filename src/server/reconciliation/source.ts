import 'server-only'

import { and, eq, getTableColumns, max, sql, type SQL } from 'drizzle-orm'

import type { LastCheck } from '~domain/reconciliation/proof'
import {
  importProblem,
  type ImportProblem,
  type ReconSource,
} from '~domain/reconciliation/statement'
import type { Db, Executor, Tx } from '~server/db/client'
import { withTx } from '~server/db/client'
import { externalStatements, reconSources } from '~server/db/schema'

/** The only source so far (RECON_SOURCES). */
export const BANK: ReconSource = 'bank'

export type SourceRow = typeof reconSources.$inferSelect

/** The statements of the one account, for a query on external_statements. */
export const ofTheBank = and(
  eq(externalStatements.source, BANK),
  eq(externalStatements.asset, 'USD')
)

/**
 * When the first statement began, or null before any. What is dated
 * before it is in that statement's opening balance, so no line is
 * expected for it.
 */
export const statementsBeganAt = (): SQL =>
  sql`(select min(${externalStatements.periodStart}) from ${externalStatements} where ${ofTheBank})`

/** Makes the source's row, at the first run, on the app's clock. */
export async function openSource(db: Executor, now: Date): Promise<void> {
  await db
    .insert(reconSources)
    .values({ source: BANK, watchingSince: now, nextRunAt: now })
    .onConflictDoNothing()
}

/**
 * Runs one step of the work in a transaction that holds the source, or
 * answers null when another run holds it. Every write of
 * reconciliation goes through this lock or lockSource, so two runs, or
 * a run and a person, take turns.
 */
export function withSource<T>(
  db: Db,
  step: (tx: Tx, source: SourceRow) => Promise<T>
): Promise<T | null> {
  return withTx(db, async (tx) => {
    const [source] = await tx
      .select()
      .from(reconSources)
      .where(eq(reconSources.source, BANK))
      .for('update', { skipLocked: true })
    return source ? step(tx, source) : null
  })
}

/** Waits for the source, for the action of a person. */
export async function lockSource(tx: Tx): Promise<void> {
  await tx
    .select({ source: reconSources.source })
    .from(reconSources)
    .where(eq(reconSources.source, BANK))
    .for('update')
}

/** What a check has in front of it. It is kept once the check is done. */
export interface CheckScope {
  /** The end of the last imported period. */
  checkedTo: Date
  /**
   * The database's clock, the one a journal is written by. A journal
   * from before it is there for the check to see.
   */
  checkedJournalsBefore: Date
}

/** The scope of a check that starts now, or null before any statement. */
export async function checkScope(tx: Tx): Promise<CheckScope | null> {
  const [row] = await tx
    .select({
      checkedTo: max(externalStatements.periodEnd),
      checkedJournalsBefore: sql<Date>`now()`.mapWith(
        externalStatements.importedAt
      ),
    })
    .from(externalStatements)
    .where(ofTheBank)
  const { checkedTo, checkedJournalsBefore } = row
  return checkedTo && { checkedTo, checkedJournalsBefore }
}

export interface ImportStatus {
  problem: ImportProblem | null
  lastError: string | null
  /** The number of the last imported statement. */
  lastSequence: number | null
  /** Up to when statements have come. Null before the first. */
  coveredTo: Date | null
  nextRunAt: Date | null
  /** The last check that ran to its end. Null before the first. */
  lastCheck: LastCheck | null
}

const NOT_STARTED: ImportStatus = {
  problem: null,
  lastError: null,
  lastSequence: null,
  coveredTo: null,
  nextRunAt: null,
  lastCheck: null,
}

/**
 * Where the import stands, for the sweeper, the home and the screens.
 * One statement, because the sweeper asks it on every run, most of
 * which find nothing due.
 */
export async function importStatus(
  db: Executor,
  now: Date
): Promise<ImportStatus> {
  const [source] = await db
    .select({
      ...getTableColumns(reconSources),
      coveredTo: sql<Date | null>`(
        select max(${externalStatements.periodEnd}) from ${externalStatements}
         where ${ofTheBank})`.mapWith(externalStatements.periodEnd),
    })
    .from(reconSources)
    .where(eq(reconSources.source, BANK))
  // Background work has not run once: there is nothing to say yet
  if (!source) return NOT_STARTED
  const { lastError, lastSequence, nextRunAt, checkedAt, checkedTo } = source
  return {
    problem: importProblem(
      { lastError, coveredTo: source.coveredTo ?? source.watchingSince },
      now
    ),
    lastError,
    lastSequence,
    coveredTo: source.coveredTo,
    nextRunAt,
    lastCheck:
      checkedAt && checkedTo ? { at: checkedAt, coveredTo: checkedTo } : null,
  }
}
