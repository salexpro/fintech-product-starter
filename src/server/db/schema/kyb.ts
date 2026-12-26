import { sql, type SQL } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

import {
  BUSINESS_APPLICATION_STATES,
  KYB_CHANGE_REQUEST_CODES,
  OPEN_BUSINESS_STATES,
  type BusinessApplicationState,
  type KybChangeRequest,
} from '../../../domain/business/application'
import {
  AUTHORITIES,
  BUSINESS_ACTIVITIES,
  CONTROL_TYPES,
  FULL_SHARE_BPS,
  LEGAL_FORMS,
  NO_OWNER_REASONS,
  type Authority,
  type BusinessActivity,
  type ControlType,
  type LegalForm,
  type NoOwnerReason,
} from '../../../domain/business/details'
import { MAX_OWNER_THRESHOLD_BPS } from '../../../domain/business/parties'
import {
  CHECK_OUTCOMES,
  type CheckOutcome,
} from '../../../domain/business/sandbox'
import {
  RESIDENCE_COUNTRIES,
  type ResidenceCountry,
} from '../../../domain/onboarding/answers'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { nameWords, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

const orNull = (column: AnyPgColumn, rule: SQL) =>
  sql`${column} is null or ${rule}`
const reasonCode = (column: AnyPgColumn) =>
  orNull(column, sql`${column} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`)

/**
 * One row per application to have a business verified. A customer has at
 * most one that is still going. It holds no name: what the applicant
 * says is in `kyb_sendings` and `kyb_parties`, a set of rows for each
 * time it is sent.
 */
export const kybApplications = pgTable(
  'kyb_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull(),
    /** Always `business`: with the foreign key below, never a person. */
    customerKind: text('customer_kind')
      .$type<'business'>()
      .notNull()
      .default('business'),
    state: text('state')
      .$type<BusinessApplicationState>()
      .notNull()
      .default('draft'),
    /** How many times it was sent. Part of the key of every event. */
    submissions: integer('submissions').notNull().default(0),
    /** Times the provider was asked in the current step. */
    attempt: integer('attempt').notNull().default(0),
    /**
     * When background work looks at the row next: to ask the provider
     * again, or to close an application the applicant left alone.
     */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** The provider's own id for its checks of this sending. */
    providerReference: text('provider_reference'),

    /** What a reviewer asked to change, while it waits for that. */
    requestedChange: text('requested_change').$type<KybChangeRequest>(),
    /** Why it ended as it did, as a reason code. Never a sentence. */
    decisionReason: text('decision_reason'),
    /** After a rejection: whether a new application may follow. */
    retryAllowed: boolean('retry_allowed').notNull().default(false),
    /** When the names were removed. */
    purgedAt: timestamptz('purged_at'),

    version: rowVersion(),
    submittedAt: timestamptz('submitted_at'),
    decidedAt: timestamptz('decided_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      'kyb_applications_customer_kind_check',
      oneOf(table.customerKind, ['business'])
    ),
    foreignKey({
      name: 'kyb_applications_customer_kind_fk',
      columns: [table.customerId, table.customerKind],
      foreignColumns: [customers.id, customers.kind],
    }),
    check(
      'kyb_applications_state_check',
      oneOf(table.state, BUSINESS_APPLICATION_STATES)
    ),
    check(
      'kyb_applications_purged_check',
      sql`${table.purgedAt} is null or ${table.state} in ('rejected', 'expired')`
    ),
    check(
      'kyb_applications_requested_change_check',
      orNull(
        table.requestedChange,
        oneOf(table.requestedChange, KYB_CHANGE_REQUEST_CODES)
      )
    ),
    check(
      'kyb_applications_decision_reason_check',
      reasonCode(table.decisionReason)
    ),
    check(
      'kyb_applications_counts_check',
      sql`${table.submissions} >= 0 and ${table.attempt} >= 0`
    ),
    uniqueIndex('kyb_applications_one_open')
      .on(table.customerId)
      .where(oneOf(table.state, OPEN_BUSINESS_STATES)),
    index('kyb_applications_customer_idx').on(
      table.customerId,
      table.createdAt
    ),
    // What the sweeper reads
    index('kyb_applications_due_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.nextAttemptAt} is not null`),
    // What staff read: the queue
    index('kyb_applications_review_idx')
      .on(table.updatedAt)
      .where(sql`${table.state} = 'in_review'`),
  ]
)

/**
 * What one sending of an application says about the company. A new
 * sending writes a new row, so what was reviewed stays as it was. The
 * row numbered one above `submissions` is the applicant's draft of the
 * next one, which staff are never shown.
 *
 * The names of a business and its people live in this table and in
 * `kyb_parties`, and nowhere else. The purge deletes the rows of both
 * (src/server/business/purge.ts).
 */
export const kybSendings = pgTable(
  'kyb_sendings',
  {
    applicationId: uuid('application_id')
      .notNull()
      .references(() => kybApplications.id),
    submission: integer('submission').notNull(),

    // The company: all of it, or none in a draft that has not chosen one
    legalName: text('legal_name'),
    legalForm: text('legal_form').$type<LegalForm>(),
    registrationNumber: text('registration_number'),
    country: text('country').$type<ResidenceCountry>(),
    registeredAddress: text('registered_address'),
    activity: text('activity').$type<BusinessActivity>(),

    /** Why no owner is named, when none is. */
    noOwnerReason: text('no_owner_reason').$type<NoOwnerReason>(),
    /** The ownership threshold it was sent under. Null until it is sent. */
    thresholdBps: integer('threshold_bps'),
    /** What the check of the company found. Null until it has. */
    companyOutcome: text('company_outcome').$type<CheckOutcome>(),
    companyReason: text('company_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.submission] }),
    check('kyb_sendings_submission_check', sql`${table.submission} >= 1`),
    check(
      'kyb_sendings_company_check',
      sql`num_nulls(${table.legalName}, ${table.legalForm}, ${table.registrationNumber}, ${table.country}, ${table.registeredAddress}, ${table.activity}) in (0, 6)`
    ),
    // Sent means with a company, and checked means sent
    check(
      'kyb_sendings_sent_check',
      sql`(${table.thresholdBps} is null or ${table.legalName} is not null) and (${table.companyOutcome} is null or ${table.thresholdBps} is not null)`
    ),
    check(
      'kyb_sendings_lists_check',
      sql`(${orNull(table.legalForm, oneOf(table.legalForm, LEGAL_FORMS))}) and (${orNull(table.country, oneOf(table.country, RESIDENCE_COUNTRIES))}) and (${orNull(table.activity, oneOf(table.activity, BUSINESS_ACTIVITIES))}) and (${orNull(table.noOwnerReason, oneOf(table.noOwnerReason, NO_OWNER_REASONS))}) and (${orNull(table.companyOutcome, oneOf(table.companyOutcome, CHECK_OUTCOMES))})`
    ),
    check('kyb_sendings_reason_check', reasonCode(table.companyReason)),
    check(
      'kyb_sendings_threshold_check',
      orNull(
        table.thresholdBps,
        sql`${table.thresholdBps} between 1 and ${sql.raw(String(MAX_OWNER_THRESHOLD_BPS))}`
      )
    ),
    // Staff find a business by the start of any part of its name
    index('kyb_sendings_name_search_idx').using(
      'gin',
      nameWords(table.legalName)
    ),
  ]
)

/**
 * The people behind a business, one row a person and sending: owners,
 * controllers, directors, senior managers and the applicant. A sending
 * writes new rows, so a person who was taken off the list still shows.
 * The rows of a draft carry the number of the sending to come.
 */
export const kybParties = pgTable(
  'kyb_parties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id').notNull(),
    submission: integer('submission').notNull(),
    name: text('name').notNull(),
    country: text('country').$type<ResidenceCountry>().notNull(),
    /** The share they hold, in hundredths of a percent. */
    shareBps: integer('share_bps').notNull(),
    control: text('control').$type<ControlType>(),
    isDirector: boolean('is_director').notNull(),
    isSeniorManager: boolean('is_senior_manager').notNull(),
    isApplicant: boolean('is_applicant').notNull(),
    /** Why the applicant may act for the business. */
    authority: text('authority').$type<Authority>(),
    politicallyExposed: boolean('politically_exposed').notNull(),
    throughCompany: boolean('through_company').notNull(),
    /** What the check of them found. Null until it has. */
    outcome: text('outcome').$type<CheckOutcome>(),
    reason: text('reason'),
  },
  (table) => [
    foreignKey({
      name: 'kyb_parties_sending_fk',
      columns: [table.applicationId, table.submission],
      foreignColumns: [kybSendings.applicationId, kybSendings.submission],
    }),
    check(
      'kyb_parties_country_check',
      oneOf(table.country, RESIDENCE_COUNTRIES)
    ),
    check(
      'kyb_parties_share_check',
      sql`${table.shareBps} between 0 and ${sql.raw(String(FULL_SHARE_BPS))}`
    ),
    check(
      'kyb_parties_control_check',
      orNull(table.control, oneOf(table.control, CONTROL_TYPES))
    ),
    check(
      'kyb_parties_authority_check',
      sql`(${table.isApplicant} and ${table.authority} is not null and ${oneOf(table.authority, AUTHORITIES)}) or (not ${table.isApplicant} and ${table.authority} is null)`
    ),
    check(
      'kyb_parties_role_check',
      sql`${table.shareBps} > 0 or ${table.control} is not null or ${table.isDirector} or ${table.isSeniorManager} or ${table.isApplicant}`
    ),
    check(
      'kyb_parties_outcome_check',
      orNull(table.outcome, oneOf(table.outcome, CHECK_OUTCOMES))
    ),
    check('kyb_parties_reason_check', reasonCode(table.reason)),
    uniqueIndex('kyb_parties_one_applicant')
      .on(table.applicationId, table.submission)
      .where(sql`${table.isApplicant}`),
    index('kyb_parties_application_idx').on(
      table.applicationId,
      table.submission
    ),
  ]
)
