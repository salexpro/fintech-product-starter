import { sql } from 'drizzle-orm'
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  HOLD_PAST_REJECT_NOTES,
  HOLD_REJECT_NOTES,
  HOLD_RELEASE_NOTES,
  HOLD_STATES,
  type HoldNote,
  type HoldState,
} from '../../../domain/compliance/holds'
import {
  COUNTERPARTY_KINDS,
  SCREENING_DIRECTIONS,
  SCREENING_SUBJECTS,
  type CounterpartyKind,
  type ScreeningDirection,
  type ScreeningSubjectType,
} from '../../../domain/compliance/screening'
import type { AssetCode } from '../../../domain/money/assets'
import type { Json } from '../../../domain/shared/json'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion } from './columns'
import { customers } from './customers'

/**
 * A point in time kept to the millisecond. The lists of holds are paged
 * by these columns, and the cursor carries the time through JavaScript,
 * which holds milliseconds and no more. A column with microseconds
 * would give a time the cursor cannot name exactly, and a page boundary
 * could then repeat a row.
 */
const timestampMs = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date', precision: 3 })

/**
 * Movements of money that a screening check flagged and that wait for a
 * person, one row per hold.
 *
 * A hold points at its subject by type and id, with no foreign key: the
 * subject belongs to another module (a transfer today), and neither
 * module reads the other's tables. Everything ops needs to see of the
 * subject is copied here when the hold is opened, and never changes.
 *
 * A row is opened by the check behind `screen`, decided once by a
 * person, and never deleted. Every change of `state` also writes a row
 * to the transitions log and the audit log.
 */
export const screeningHolds = pgTable(
  'screening_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The kind of record that is held. The outbox uses the same names. */
    subjectType: text('subject_type').$type<ScreeningSubjectType>().notNull(),
    subjectId: text('subject_id').notNull(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    state: text('state').$type<HoldState>().notNull().default('open'),
    /** Why it was opened, as a code such as SCREENING_AMOUNT_LIMIT. */
    reason: text('reason').notNull(),
    /** The provider's own id for its check. Null when it could not check. */
    providerReference: text('provider_reference'),

    // The request as it was screened
    direction: text('direction').$type<ScreeningDirection>().notNull(),
    asset: text('asset')
      .$type<AssetCode>()
      .notNull()
      .references(() => assets.code),
    amount: minorUnits('amount').notNull(),
    counterpartyKind: text('counterparty_kind').$type<CounterpartyKind>(),
    /** Masked. The whole reference stays with the flow that owns it. */
    counterpartyReference: text('counterparty_reference'),

    /** What the rule or the provider found. For ops, never for the customer. */
    details: jsonb('details')
      .$type<{ [key: string]: Json }>()
      .notNull()
      .default({}),

    /** The user id of the member of staff who decided. */
    decidedBy: text('decided_by'),
    decidedAt: timestampMs('decided_at'),
    /**
     * Why it was decided, from the list of its decision. Null while open,
     * and on a release from before a release said why.
     */
    note: text('note').$type<HoldNote>(),

    version: rowVersion(),
    createdAt: timestampMs('created_at').notNull().defaultNow(),
    updatedAt: timestampMs('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check('screening_holds_state_check', oneOf(table.state, HOLD_STATES)),
    check(
      'screening_holds_subject_type_check',
      oneOf(table.subjectType, SCREENING_SUBJECTS)
    ),
    check(
      'screening_holds_direction_check',
      oneOf(table.direction, SCREENING_DIRECTIONS)
    ),
    check(
      'screening_holds_reason_check',
      sql`${table.reason} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    check('screening_holds_amount_check', sql`${table.amount} > 0`),
    // A counterparty has a kind and a reference, or there is none
    check(
      'screening_holds_counterparty_check',
      sql`(${table.counterpartyKind} is null) = (${table.counterpartyReference} is null)`
    ),
    check(
      'screening_holds_counterparty_kind_check',
      sql`${table.counterpartyKind} is null or ${oneOf(table.counterpartyKind, COUNTERPARTY_KINDS)}`
    ),
    // Who decided and when are recorded exactly when the hold is decided
    check(
      'screening_holds_decision_check',
      sql`(${table.state} = 'open') = (${table.decidedBy} is null) and (${table.state} = 'open') = (${table.decidedAt} is null)`
    ),
    // An open hold has no note, and a rejection always has one. A
    // release has one too: the code sees to that. Here it may be null,
    // for the releases made before one was asked for
    check(
      'screening_holds_note_check',
      sql`case ${table.state} when 'open' then ${table.note} is null when 'rejected' then ${table.note} is not null else true end`
    ),
    // From the list of its decision, and never from the other's
    check(
      'screening_holds_note_value_check',
      sql`${table.note} is null or (${table.state} = 'released' and ${oneOf(table.note, HOLD_RELEASE_NOTES)}) or (${table.state} = 'rejected' and ${oneOf(table.note, [...HOLD_PAST_REJECT_NOTES, ...HOLD_REJECT_NOTES])})`
    ),
    // One open hold per subject. Two checks of one subject at the same
    // moment cannot both open one.
    uniqueIndex('screening_holds_one_open_per_subject')
      .on(table.subjectType, table.subjectId)
      .where(sql`${table.state} = 'open'`),
    // "Has this subject been held before, and how did it end?"
    index('screening_holds_subject_idx').on(
      table.subjectType,
      table.subjectId,
      table.createdAt
    ),
    // The queue: open holds, oldest first
    index('screening_holds_open_idx')
      .on(table.createdAt, table.id)
      .where(sql`${table.state} = 'open'`),
    // What was decided, newest first
    index('screening_holds_decided_idx')
      .on(table.decidedAt, table.id)
      .where(sql`${table.state} <> 'open'`),
  ]
)
