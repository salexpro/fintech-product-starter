import { sql } from 'drizzle-orm'
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  BREAK_STATES,
  BREAK_TYPES,
  RESOLVE_REASONS,
  type BreakState,
  type BreakType,
  type ResolveReason,
} from '../../../domain/reconciliation/break'
import {
  MATCH_RULES,
  type MatchRule,
} from '../../../domain/reconciliation/matching'
import {
  BANK_DIRECTIONS,
  BANK_LINE_KINDS,
  RECON_SOURCES,
  type BankDirection,
  type BankLineKind,
  type ReconSource,
} from '../../../domain/reconciliation/statement'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'
import { ledgerJournals } from './ledger'
import { orders } from './orders'
import { transfers } from './transfers'

// Reconciliation with outside records: what the bank says it booked,
// which line is which journal, and what does not agree. Nothing here
// moves money. See docs/reconciliation.md.

/** Where the import of each source stands. One row a source. */
export const reconSources = pgTable(
  'recon_sources',
  {
    source: text('source').$type<ReconSource>().primaryKey(),
    /** When it was first asked, on the app's clock. */
    watchingSince: timestamptz('watching_since').notNull(),
    /** When to look again. Every run before then does nothing. */
    nextRunAt: timestamptz('next_run_at').notNull(),
    /** The number of the last imported statement. */
    lastSequence: integer('last_sequence'),
    /** Why the last try to import failed, as a code. */
    lastError: text('last_error'),
    /** Tries that failed in a row, for the growing wait. */
    failures: integer('failures').notNull().default(0),
    // What the last round that ran to its end had looked at. A line or a
    // journal it saw past its time and made no break of is a fault, and
    // one it could not have seen only waits for the next
    /** When it ran, on the app's clock. */
    checkedAt: timestamptz('checked_at'),
    /** The end of the last statement it had. */
    checkedTo: timestamptz('checked_to'),
    /** It saw the journals written before this, on the database's clock. */
    checkedJournalsBefore: timestamptz('checked_journals_before'),
  },
  (table) => [
    check('recon_sources_source_check', oneOf(table.source, RECON_SOURCES)),
    check(
      'recon_sources_last_error_check',
      sql`${table.lastError} is null or ${table.lastError} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
  ]
)

/** A statement as it was imported. Append-only. */
export const externalStatements = pgTable(
  'external_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').$type<ReconSource>().notNull(),
    asset: text('asset')
      .notNull()
      .references(() => assets.code),
    providerStatementId: text('provider_statement_id').notNull(),
    sequence: integer('sequence').notNull(),
    /** The period covers its start and not its end, the cut-off. */
    periodStart: timestamptz('period_start').notNull(),
    periodEnd: timestamptz('period_end').notNull(),
    /** Minor units. Below zero for an overdrawn account. */
    openingBalance: minorUnits('opening_balance').notNull(),
    closingBalance: minorUnits('closing_balance').notNull(),
    /** What the statement said, as a hash (statementHash). */
    contentHash: text('content_hash').notNull(),
    importedAt: timestamptz('imported_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'external_statements_source_check',
      oneOf(table.source, RECON_SOURCES)
    ),
    check(
      'external_statements_period_check',
      sql`${table.periodEnd} > ${table.periodStart}`
    ),
    unique('external_statements_provider_id_key').on(
      table.source,
      table.asset,
      table.providerStatementId
    ),
    unique('external_statements_sequence_key').on(
      table.source,
      table.asset,
      table.sequence
    ),
  ]
)

/** One line of a statement. Append-only. */
export const externalStatementLines = pgTable(
  'external_statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    statementId: uuid('statement_id')
      .notNull()
      .references(() => externalStatements.id),
    source: text('source').$type<ReconSource>().notNull(),
    /** The bank's id for the line. */
    providerLineId: text('provider_line_id').notNull(),
    direction: text('direction').$type<BankDirection>().notNull(),
    amount: minorUnits('amount').notNull(),
    kind: text('kind').$type<BankLineKind>().notNull(),
    /** When the bank booked it: this decides its day. */
    bookedAt: timestamptz('booked_at').notNull(),
    /** Only shown. */
    valueDate: date('value_date', { mode: 'string' }),
    providerReference: text('provider_reference'),
    ourReference: text('our_reference'),
    /** Short and masked (cleanDescription). Never logged. */
    description: text('description'),
  },
  (table) => [
    check(
      'external_statement_lines_direction_check',
      oneOf(table.direction, BANK_DIRECTIONS)
    ),
    check(
      'external_statement_lines_kind_check',
      oneOf(table.kind, BANK_LINE_KINDS)
    ),
    check('external_statement_lines_amount_check', sql`${table.amount} > 0`),
    unique('external_statement_lines_provider_id_key').on(
      table.source,
      table.providerLineId
    ),
    index('external_statement_lines_statement_idx').on(
      table.statementId,
      table.bookedAt,
      table.id
    ),
    index('external_statement_lines_reference_idx').on(table.providerReference),
    index('external_statement_lines_our_reference_idx').on(table.ourReference),
  ]
)

/**
 * A line and what it was matched with: a journal, or another line that
 * cancels it out. A pair of lines is two rows, one for each. A line and
 * a journal are used once. Append-only, and a trigger refuses a match
 * of unequal amounts or of the wrong direction.
 */
export const reconMatches = pgTable(
  'recon_matches',
  {
    lineId: uuid('line_id')
      .primaryKey()
      .references(() => externalStatementLines.id),
    journalId: uuid('journal_id')
      .unique()
      .references(() => ledgerJournals.id),
    offsetLineId: uuid('offset_line_id')
      .unique()
      .references(() => externalStatementLines.id),
    rule: text('rule').$type<MatchRule>().notNull(),
    matchedAt: timestamptz('matched_at').notNull().defaultNow(),
  },
  (table) => [
    check('recon_matches_rule_check', oneOf(table.rule, MATCH_RULES)),
    check(
      'recon_matches_one_other_side_check',
      sql`num_nonnulls(${table.journalId}, ${table.offsetLineId}) = 1`
    ),
    check(
      'recon_matches_not_itself_check',
      sql`${table.offsetLineId} is distinct from ${table.lineId}`
    ),
  ]
)

/**
 * What does not agree and will not by waiting: a line, a journal, or
 * both when their amounts differ. A break is never deleted and never
 * opens again.
 */
export const reconBreaks = pgTable(
  'recon_breaks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').$type<BreakType>().notNull(),
    state: text('state').$type<BreakState>().notNull().default('open'),
    lineId: uuid('line_id')
      .unique()
      .references(() => externalStatementLines.id),
    journalId: uuid('journal_id')
      .unique()
      .references(() => ledgerJournals.id),
    /**
     * Whose money it is about, when a reference says. Staff do not see
     * the breaks about their own account.
     */
    customerId: uuid('customer_id').references(() => customers.id),
    transferId: uuid('transfer_id').references(() => transfers.id),
    orderId: uuid('order_id').references(() => orders.id),
    /** Signed minor units of each side: into the bank is above zero. */
    bankAmount: minorUnits('bank_amount'),
    ledgerAmount: minorUnits('ledger_amount'),
    /** When the bank booked it, or the ledger where the bank has none. */
    bookedAt: timestamptz('booked_at').notNull(),
    openedAt: timestamptz('opened_at').notNull(),
    endedAt: timestamptz('ended_at'),
    reason: text('reason').$type<ResolveReason>(),
    /** The user id of the member of staff who resolved it. */
    resolvedBy: text('resolved_by'),
    version: rowVersion(),
  },
  (table) => [
    check('recon_breaks_type_check', oneOf(table.type, BREAK_TYPES)),
    check('recon_breaks_state_check', oneOf(table.state, BREAK_STATES)),
    check(
      'recon_breaks_reason_check',
      sql`${table.reason} is null or ${oneOf(table.reason, RESOLVE_REASONS)}`
    ),
    // Each side has its amount exactly when it is there
    check(
      'recon_breaks_sides_check',
      sql`num_nonnulls(${table.lineId}, ${table.journalId}) >= 1 and (${table.lineId} is null) = (${table.bankAmount} is null) and (${table.journalId} is null) = (${table.ledgerAmount} is null)`
    ),
    check(
      'recon_breaks_resolved_check',
      sql`(${table.state} = 'resolved') = (${table.reason} is not null) and (${table.state} = 'resolved') = (${table.resolvedBy} is not null)`
    ),
    check(
      'recon_breaks_ended_check',
      sql`(${table.state} = 'open') = (${table.endedAt} is null)`
    ),
    // The queue, the longest wait first, and the ended ones
    index('recon_breaks_state_idx').on(table.state, table.openedAt, table.id),
  ]
)
