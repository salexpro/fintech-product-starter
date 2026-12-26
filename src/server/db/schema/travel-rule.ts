import { sql, type SQL } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

import {
  RECIPIENTS,
  WALLET_HOLDERS,
  type Recipient,
  type WalletHolder,
} from '../../../domain/travel-rule/details'
import {
  TRAVEL_RULE_APPROVE_NOTES,
  TRAVEL_RULE_REJECT_NOTES,
  type TravelRuleApproveNote,
  type TravelRuleRejectNote,
} from '../../../domain/travel-rule/ops-gate'
import {
  TRAVEL_RULE_DECLINE_REASONS,
  TRAVEL_RULE_METHODS,
  TRAVEL_RULE_REVIEW_REASONS,
  TRAVEL_RULE_STATES,
  type TravelRuleDeclineReason,
  type TravelRuleMethod,
  type TravelRuleReviewReason,
  type TravelRuleState,
} from '../../../domain/travel-rule/record'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'
import { transfers } from './transfers'

const orNull = (column: AnyPgColumn, rule: SQL) =>
  sql`${column} is null or ${rule}`

/**
 * One row per send of ACUSD to an outside address, written with the
 * send: what the customer said about the address, the thresholds in
 * force, and how the Travel Rule was met. It holds ids and codes and
 * never a name of a person. Those are in `travel_rule_parties`.
 */
export const travelRuleRecords = pgTable(
  'travel_rule_records',
  {
    transferId: uuid('transfer_id')
      .primaryKey()
      .references(() => transfers.id),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    state: text('state').$type<TravelRuleState>().notNull(),

    // What the customer said, as it was when the send was made
    heldBy: text('held_by').$type<WalletHolder>().notNull(),
    /** The provider's id on the vendor's list. Null for one not on it. */
    providerId: text('provider_id'),
    /** What the vendor called it then: the name of a company. */
    providerName: text('provider_name'),
    recipient: text('recipient').$type<Recipient>().notNull(),

    // The thresholds in force when the send was made
    exchangeFrom: minorUnits('exchange_from').notNull(),
    controlFrom: minorUnits('control_from').notNull(),

    // What the vendor said about the address. Null until it was asked
    assessedHolderId: text('assessed_holder_id'),
    assessedHolderName: text('assessed_holder_name'),
    controlShown: boolean('control_shown'),

    /** How it was satisfied. */
    method: text('method').$type<TravelRuleMethod>(),
    /** Why it waits, or waited, for a person. */
    reviewReason: text('review_reason').$type<TravelRuleReviewReason>(),
    /** Since when it has waited, on the app's clock. The queue's order. */
    reviewAt: timestamptz('review_at'),
    declineReason: text('decline_reason').$type<TravelRuleDeclineReason>(),

    /** The vendor's own id for the exchange, once it took the message. */
    providerReference: text('provider_reference'),
    /** Steps queued so far. It keys the events of the record. */
    steps: integer('steps').notNull().default(0),
    /** When to ask the vendor again. Null while nothing is waited for. */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** When a missing answer sends the record to a person. */
    answerDueAt: timestamptz('answer_due_at'),

    // The person who approved or rejected it, and why
    decidedBy: text('decided_by'),
    decidedAt: timestamptz('decided_at'),
    note: text('note').$type<TravelRuleApproveNote | TravelRuleRejectNote>(),

    version: rowVersion(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      'travel_rule_records_state_check',
      oneOf(table.state, TRAVEL_RULE_STATES)
    ),
    check(
      'travel_rule_records_facts_check',
      sql`${oneOf(table.heldBy, WALLET_HOLDERS)} and ${oneOf(table.recipient, RECIPIENTS)} and (${table.providerId} is null or ${table.heldBy} = 'provider') and (${table.providerId} is null) = (${table.providerName} is null)`
    ),
    check(
      'travel_rule_records_thresholds_check',
      sql`${table.exchangeFrom} >= 0 and ${table.controlFrom} >= 0`
    ),
    check(
      'travel_rule_records_method_check',
      sql`(${table.state} = 'satisfied') = (${table.method} is not null) and (${orNull(table.method, oneOf(table.method, TRAVEL_RULE_METHODS))})`
    ),
    // A record that waits for a person says why and since when
    check(
      'travel_rule_records_review_check',
      sql`(${table.state} <> 'in_review' or (${table.reviewReason} is not null and ${table.reviewAt} is not null)) and (${orNull(table.reviewReason, oneOf(table.reviewReason, TRAVEL_RULE_REVIEW_REASONS))})`
    ),
    // A person's no carries a note, and a provider's a reason
    check(
      'travel_rule_records_declined_check',
      sql`(${table.state} <> 'declined' or num_nonnulls(${table.declineReason}, ${table.note}) = 1) and (${orNull(table.declineReason, oneOf(table.declineReason, TRAVEL_RULE_DECLINE_REASONS))})`
    ),
    check(
      'travel_rule_records_sent_check',
      sql`${table.state} <> 'sent' or (${table.providerReference} is not null and ${table.nextAttemptAt} is not null and ${table.answerDueAt} is not null)`
    ),
    check(
      'travel_rule_records_decided_check',
      sql`num_nulls(${table.decidedBy}, ${table.decidedAt}, ${table.note}) in (0, 3) and (${table.method} is null or (${table.method} = 'approved') = (${table.note} is not null)) and (${orNull(table.note, oneOf(table.note, [...TRAVEL_RULE_APPROVE_NOTES, ...TRAVEL_RULE_REJECT_NOTES]))})`
    ),
    check('travel_rule_records_steps_check', sql`${table.steps} >= 0`),
    // What the sweeper reads
    index('travel_rule_records_due_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.nextAttemptAt} is not null`),
    // What staff read: the queue, the longest wait first
    index('travel_rule_records_review_idx')
      .on(table.reviewAt, table.transferId)
      .where(sql`${table.state} = 'in_review'`),
    // Every record, newest first
    index('travel_rule_records_created_idx').on(
      table.createdAt.desc(),
      table.transferId.desc()
    ),
  ]
)

/**
 * The names in a Travel Rule record. A row of its own, so the names can
 * go while the record stays: the purge deletes it once `delete_after`
 * has passed (src/server/travel-rule/purge.ts).
 */
export const travelRuleParties = pgTable(
  'travel_rule_parties',
  {
    transferId: uuid('transfer_id').primaryKey(),
    /** The customer's name when the send was made. Null if they had none. */
    originatorName: text('originator_name'),
    recipientName: text('recipient_name'),
    /** Set when the send ends. Null while it is under way. */
    deleteAfter: timestamptz('delete_after'),
  },
  (table) => [
    foreignKey({
      name: 'travel_rule_parties_record_fk',
      columns: [table.transferId],
      foreignColumns: [travelRuleRecords.transferId],
    }),
    index('travel_rule_parties_due_idx')
      .on(table.deleteAfter)
      .where(sql`${table.deleteAfter} is not null`),
  ]
)
