import 'server-only'

import { and, desc, eq, inArray } from 'drizzle-orm'

import { backoffDelayMs } from '~domain/outbox/backoff'
import {
  checkStatement,
  cleanDescription,
  statementHash,
  type BankStatement,
  type StatementRefusal,
} from '~domain/reconciliation/statement'
import { writeAudit } from '~server/audit/write'
import type { Db, Tx } from '~server/db/client'
import {
  externalStatementLines,
  externalStatements,
  reconSources,
} from '~server/db/schema'
import { classifyProviderError } from '~server/providers/errors'
import { statementsProvider } from '~server/providers/statements'

import { BANK, ofTheBank, withSource, type SourceRow } from './source'

/** How often the bank is asked and the open items are looked at again. */
export const RECON_INTERVAL_MS = 15 * 60 * 1000

/** Rows an insert takes at once, well under Postgres's limit of values. */
const LINES_PER_INSERT = 1_000

/**
 * - `imported`: a new statement is in. There may be another.
 * - `none`: the bank has no newer one, or sent the last one again.
 * - `failed`: the statement was refused, or the bank did not answer.
 *   The source says why and when to try again.
 * - `busy`: another run has the source.
 */
export type ImportOutcome = 'imported' | 'none' | 'failed' | 'busy'

const updateSource = (tx: Tx, set: Partial<SourceRow>) =>
  tx.update(reconSources).set(set).where(eq(reconSources.source, BANK))

/** Why the statement is refused, `replay` for one we have, or null. */
async function refusalOf(
  tx: Tx,
  statement: BankStatement,
  hash: string
): Promise<StatementRefusal | 'replay' | null> {
  const [known] = await tx
    .select({ hash: externalStatements.contentHash })
    .from(externalStatements)
    .where(
      and(ofTheBank, eq(externalStatements.providerStatementId, statement.id))
    )
  if (known) return known.hash === hash ? 'replay' : 'STATEMENT_CONTENT_CHANGED'

  const [last] = await tx
    .select({
      sequence: externalStatements.sequence,
      periodEnd: externalStatements.periodEnd,
      closing: externalStatements.closingBalance,
    })
    .from(externalStatements)
    .where(ofTheBank)
    .orderBy(desc(externalStatements.sequence))
    .limit(1)
  const refusal = checkStatement(statement, last ?? null)
  if (refusal || statement.lines.length === 0) return refusal

  // A line the bank already put on another statement
  const [repeated] = await tx
    .select({ id: externalStatementLines.id })
    .from(externalStatementLines)
    .where(
      and(
        eq(externalStatementLines.source, BANK),
        inArray(
          externalStatementLines.providerLineId,
          statement.lines.map((line) => line.id)
        )
      )
    )
    .limit(1)
  return repeated ? 'STATEMENT_LINES_INVALID' : null
}

/** Writes a statement that passed its checks, and its lines. */
export async function storeStatement(
  tx: Tx,
  statement: BankStatement,
  hash: string
): Promise<void> {
  const [row] = await tx
    .insert(externalStatements)
    .values({
      source: BANK,
      asset: statement.asset,
      providerStatementId: statement.id,
      sequence: statement.sequence,
      periodStart: statement.periodStart,
      periodEnd: statement.periodEnd,
      openingBalance: statement.opening,
      closingBalance: statement.closing,
      contentHash: hash,
    })
    .returning({ id: externalStatements.id })
  for (let at = 0; at < statement.lines.length; at += LINES_PER_INSERT) {
    await tx.insert(externalStatementLines).values(
      statement.lines.slice(at, at + LINES_PER_INSERT).map((line) => ({
        statementId: row.id,
        source: BANK,
        providerLineId: line.id,
        direction: line.direction,
        amount: line.amount,
        kind: line.kind,
        bookedAt: line.bookedAt,
        valueDate: line.valueDate,
        providerReference: line.providerReference,
        ourReference: line.ourReference,
        description: cleanDescription(line.description),
      }))
    )
  }
}

/**
 * Imports one statement in the transaction that holds the source: all
 * of it, or nothing. The same statement again writes nothing. One that
 * does not pass the checks is refused whole, and the ones after it
 * wait, since each starts where the one before ended.
 */
export async function importStatement(
  tx: Tx,
  source: SourceRow,
  statement: BankStatement
): Promise<'imported' | 'none' | 'failed'> {
  const hash = statementHash(statement)
  const refusal = await refusalOf(tx, statement, hash)
  if (refusal === null) {
    await storeStatement(tx, statement, hash)
    await updateSource(tx, {
      lastSequence: statement.sequence,
      lastError: null,
      failures: 0,
    })
    return 'imported'
  }
  if (refusal === 'replay') {
    await updateSource(tx, { lastError: null, failures: 0 })
    return 'none'
  }
  await updateSource(tx, {
    lastError: refusal,
    failures: source.failures + 1,
  })
  // Said once, not at every try
  if (source.lastError !== refusal) {
    await writeAudit(tx, {
      actor: { type: 'system' },
      action: 'reconciliation.statement.refused',
      entity: { type: 'recon_source', id: BANK },
      severity: 'high',
      trigger: 'system',
      after: { reason: refusal, sequence: statement.sequence },
    })
  }
  return 'failed'
}

/**
 * Asks the bank for the statement after the last one and imports it.
 * The bank is asked outside the transaction, so a slow one holds no
 * lock. When another run imported meanwhile, the answer is dropped.
 * `sequence` is the number of the last statement that is in, and
 * `nextRunAt` when to ask again: sooner when the bank did not answer.
 */
export async function importNext(
  db: Db,
  afterSequence: number | null,
  now: Date
): Promise<{
  outcome: ImportOutcome
  sequence: number | null
  nextRunAt: Date
}> {
  const nextRunAt = new Date(now.getTime() + RECON_INTERVAL_MS)
  let statement: BankStatement | null
  try {
    statement = await statementsProvider
      .get()
      .nextStatement({ afterSequence, now })
  } catch (error) {
    const { code } = classifyProviderError(error)
    const failures = await withSource(db, async (tx, source) => {
      const count = source.failures + 1
      await updateSource(tx, { lastError: code, failures: count })
      return count
    })
    if (failures === null) {
      return { outcome: 'busy', sequence: afterSequence, nextRunAt }
    }
    const wait = backoffDelayMs(failures, Math.random(), {
      baseMs: 60_000,
      factor: 2,
      capMs: RECON_INTERVAL_MS,
    })
    return {
      outcome: 'failed',
      sequence: afterSequence,
      nextRunAt: new Date(now.getTime() + wait),
    }
  }

  const outcome = await withSource(db, async (tx, source) => {
    if (source.lastSequence !== afterSequence) return 'busy' as const
    if (statement) return importStatement(tx, source, statement)
    if (source.lastError !== null) {
      await updateSource(tx, { lastError: null, failures: 0 })
    }
    return 'none' as const
  })
  return {
    outcome: outcome ?? 'busy',
    sequence: outcome === 'imported' ? statement!.sequence : afterSequence,
    nextRunAt,
  }
}
