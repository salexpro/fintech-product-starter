import { desc, eq } from 'drizzle-orm'

import type { BreakType } from '~domain/reconciliation/break'
import {
  signedAmount,
  type BankDirection,
} from '~domain/reconciliation/statement'
import {
  externalStatementLines,
  externalStatements,
  reconBreaks,
  transfers,
} from '~server/db/schema'

import type { TestDb } from './test-db'

export interface TestBreakOptions {
  /** A line that names nothing by default. */
  type?: Exclude<BreakType, 'not_at_bank' | 'amount_differs'>
  /** The transfer it is about, and so whose money it is. */
  transferId?: string
  direction?: BankDirection
  /** In cents. 75.00 dollars by default. */
  cents?: bigint
  /** When it was opened. The end of its day by default. */
  openedAt?: Date
}

/**
 * An open break on a line of a statement of its own, the day after the
 * last statement there is, written straight to the tables.
 */
export async function openTestBreak(t: TestDb, options: TestBreakOptions = {}) {
  const [last] = await t.db
    .select()
    .from(externalStatements)
    .orderBy(desc(externalStatements.sequence))
    .limit(1)
  const sequence = (last?.sequence ?? 0) + 1
  const opening = last?.closingBalance ?? 0n
  const side = {
    direction: options.direction ?? ('in' as const),
    amount: options.cents ?? 75_00n,
  }
  const periodStart = last?.periodEnd ?? new Date('2026-02-01T00:00:00.000Z')
  const periodEnd = new Date(periodStart.getTime() + 24 * 60 * 60 * 1000)
  const [transfer] = options.transferId
    ? await t.db
        .select()
        .from(transfers)
        .where(eq(transfers.id, options.transferId))
    : []

  const [statement] = await t.db
    .insert(externalStatements)
    .values({
      source: 'bank',
      asset: 'USD',
      providerStatementId: `test-statement-${sequence}`,
      sequence,
      periodStart,
      periodEnd,
      openingBalance: opening,
      closingBalance: opening + signedAmount(side),
      contentHash: `test-${sequence}`,
    })
    .returning()
  const [line] = await t.db
    .insert(externalStatementLines)
    .values({
      ...side,
      statementId: statement.id,
      source: 'bank',
      providerLineId: `test-line-${sequence}`,
      kind: 'other',
      bookedAt: periodStart,
      ourReference: options.transferId ?? null,
    })
    .returning()
  const [row] = await t.db
    .insert(reconBreaks)
    .values({
      type: options.type ?? 'unknown_at_bank',
      lineId: line.id,
      bankAmount: signedAmount(side),
      bookedAt: line.bookedAt,
      openedAt: options.openedAt ?? periodEnd,
      transferId: options.transferId ?? null,
      customerId: transfer?.customerId ?? null,
    })
    .returning()
  return { ...row, line, statement }
}
