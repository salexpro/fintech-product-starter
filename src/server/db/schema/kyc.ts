import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  EMPLOYMENT_STATUSES,
  EXPECTED_ACTIVITY,
  INFO_REQUESTS,
  RESIDENCE_COUNTRIES,
  SOURCES_OF_FUNDS,
  type EmploymentStatus,
  type ExpectedActivity,
  type InfoRequest,
  type ResidenceCountry,
  type SourceOfFunds,
} from '../../../domain/onboarding/answers'
import {
  APPLICATION_STATES,
  OPEN_APPLICATION_STATES,
  POLLED_APPLICATION_STATES,
  type ApplicationState,
} from '../../../domain/onboarding/application'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * One row per application to have a customer's identity verified. A
 * customer can have several over time, and at most one that is still
 * going: a unique index says so, whatever the code does.
 *
 * The answers are columns with a CHECK each, not a JSON blob, so the
 * database itself holds them to the fixed lists. Nothing a visitor
 * typed can be stored here. A draft may leave some of them null; an
 * application that was sent has every one. A real product keeps more, and what it
 * keeps is personal data (docs/flows/onboarding.md).
 *
 * Staff act on a row that is in review, so it carries a version (see
 * "Rows that people act on" in docs/api.md).
 */
export const kycApplications = pgTable(
  'kyc_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    /** Always `person`: with the foreign key below, never a business. */
    customerKind: text('customer_kind')
      .$type<'person'>()
      .notNull()
      .default('person'),
    state: text('state').$type<ApplicationState>().notNull().default('draft'),
    /**
     * How many times the application was sent to the provider. It goes
     * up when the person sends again after being asked for more, and
     * it is part of the key of every event about one sending.
     */
    submissions: integer('submissions').notNull().default(0),
    /** Times the provider was asked in the current step. */
    attempt: integer('attempt').notNull().default(0),
    /** When to ask the provider again. Null when there is nothing to ask. */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** The provider's own id for its check of this application. */
    providerReference: text('provider_reference'),
    /** Where the person finishes the provider's check. */
    checkUrl: text('check_url'),

    // The answers. Null only in a draft, for a question the person has
    // not answered yet: kyc_applications_sent_answers_check
    residenceCountry: text('residence_country').$type<ResidenceCountry>(),
    employmentStatus: text('employment_status').$type<EmploymentStatus>(),
    sourceOfFunds: text('source_of_funds').$type<SourceOfFunds>(),
    politicallyExposed: boolean('politically_exposed'),
    /**
     * Whether any answers that were sent said yes to that. It stays when they
     * are sent again with a no, so a reviewer still looks.
     */
    declaredExposed: boolean('declared_exposed').notNull().default(false),
    /** Asked only when a check wants it. */
    expectedActivity: text('expected_activity').$type<ExpectedActivity>(),
    /** What a check asked for, while the application waits for it. */
    requestedInfo: text('requested_info').$type<InfoRequest>(),

    /** Why it ended as it did, as a reason code. Never a sentence. */
    outcomeReason: text('outcome_reason'),
    /** After a decline: whether a new application may follow. */
    retryAllowed: boolean('retry_allowed').notNull().default(false),

    version: rowVersion(),
    /** When it was last sent to the provider. */
    submittedAt: timestamptz('submitted_at'),
    /** When it reached a final state. */
    decidedAt: timestamptz('decided_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      'kyc_applications_customer_kind_check',
      oneOf(table.customerKind, ['person'])
    ),
    foreignKey({
      name: 'kyc_applications_customer_kind_fk',
      columns: [table.customerId, table.customerKind],
      foreignColumns: [customers.id, customers.kind],
    }),
    check(
      'kyc_applications_state_check',
      oneOf(table.state, APPLICATION_STATES)
    ),
    check(
      'kyc_applications_residence_country_check',
      oneOf(table.residenceCountry, RESIDENCE_COUNTRIES)
    ),
    check(
      'kyc_applications_employment_status_check',
      oneOf(table.employmentStatus, EMPLOYMENT_STATUSES)
    ),
    check(
      'kyc_applications_source_of_funds_check',
      oneOf(table.sourceOfFunds, SOURCES_OF_FUNDS)
    ),
    // A draft may be saved in part. Every state after it comes from a
    // sending, which needs every answer of the first form.
    check(
      'kyc_applications_sent_answers_check',
      sql`${table.state} = 'draft' or (${table.residenceCountry} is not null and ${table.employmentStatus} is not null and ${table.sourceOfFunds} is not null and ${table.politicallyExposed} is not null)`
    ),
    check(
      'kyc_applications_expected_activity_check',
      sql`${table.expectedActivity} is null or ${oneOf(table.expectedActivity, EXPECTED_ACTIVITY)}`
    ),
    check(
      'kyc_applications_requested_info_check',
      sql`${table.requestedInfo} is null or ${oneOf(table.requestedInfo, INFO_REQUESTS)}`
    ),
    check(
      'kyc_applications_outcome_reason_check',
      sql`${table.outcomeReason} is null or ${table.outcomeReason} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    check(
      'kyc_applications_counts_check',
      sql`${table.submissions} >= 0 and ${table.attempt} >= 0`
    ),
    // At most one application that is still going, per customer. The
    // routes keep to this themselves. The index is for the two requests
    // that arrive at the same moment, and for code that forgets.
    uniqueIndex('kyc_applications_one_open')
      .on(table.customerId)
      .where(oneOf(table.state, OPEN_APPLICATION_STATES)),
    // "The latest application of this customer"
    index('kyc_applications_customer_idx').on(
      table.customerId,
      table.createdAt
    ),
    // What the sweeper reads: checks that are due to be asked about
    index('kyc_applications_due_idx')
      .on(table.nextAttemptAt)
      .where(oneOf(table.state, POLLED_APPLICATION_STATES)),
    // What staff read: the queue of applications waiting for a reviewer
    index('kyc_applications_review_idx')
      .on(table.updatedAt)
      .where(sql`${table.state} = 'in_review'`),
    // The sandbox check finds its application by the provider's reference
    index('kyc_applications_reference_idx')
      .on(table.providerReference)
      .where(sql`${table.providerReference} is not null`),
  ]
)
