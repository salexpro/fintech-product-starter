import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  CONVERSION_DIRECTIONS,
  CONVERSION_STATES,
  type ConversionDirection,
  type ConversionState,
} from '../../../domain/conversions/conversion'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * One row per conversion between dollars and ACUSD. What it converts
 * from is locked in the ledger in the transaction that inserts the row.
 * Reserve and submit are posted together when the issuer accepts it,
 * and a failure reverts every step that was posted (see
 * docs/flows/conversion.md).
 *
 * The amount is in cents for both directions: ACUSD has six decimals,
 * so the same value in ACUSD is exact (ADR 0003).
 */
export const conversions = pgTable(
  'conversions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    direction: text('direction').$type<ConversionDirection>().notNull(),
    /** The dollar amount, in cents. */
    usdAmount: minorUnits('usd_amount').notNull(),
    state: text('state').$type<ConversionState>().notNull().default('locked'),
    /** How often the issuer has been asked about it. */
    attempt: integer('attempt').notNull().default(0),
    /** When to ask again. Null until it is submitted and once it is final. */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /**
     * When polling started: set when the issuer takes the conversion.
     * The maximum polling age (CONVERSION_POLLING_MAX_AGE_MS) is
     * measured from it, never from `created_at`, which the customer
     * sees and which orders their list. A person resets it to have
     * polling take the conversion up again (see the runbook).
     */
    pollingSince: timestamptz('polling_since'),
    /** The issuer's reference. Null until the issuer has accepted it. */
    providerRef: text('provider_ref'),
    /**
     * When the app learned that it was confirmed, on the app's clock. Null
     * for one from before this column was there. Nothing changes a confirmed
     * one, so `updated_at` says it for those.
     */
    confirmedAt: timestamptz('confirmed_at'),
    /** Why it failed, as a stable code. */
    reasonCode: text('reason_code'),
    /**
     * The freezes of the customer when this was asked for.
     * With more by now, the account was frozen while it was on its way, and
     * it does not go out by itself (src/server/customers/standing.ts).
     */
    customerFreezes: integer('customer_freezes').notNull().default(0),
    /**
     * The Idempotency-Key of the request that made it. Unique per
     * customer, and the id is made from the two (requestRecordId): the
     * third of the four layers (ADR 0005).
     */
    idempotencyKey: text('idempotency_key'),
    version: rowVersion(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      'conversions_direction_check',
      oneOf(table.direction, CONVERSION_DIRECTIONS)
    ),
    check('conversions_state_check', oneOf(table.state, CONVERSION_STATES)),
    check('conversions_usd_amount_check', sql`${table.usdAmount} > 0`),
    check('conversions_attempt_check', sql`${table.attempt} >= 0`),
    check(
      'conversions_reason_code_check',
      sql`${table.reasonCode} is null or ${table.reasonCode} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    // Submitted means the issuer took it, under a reference
    check(
      'conversions_provider_ref_check',
      sql`${table.state} not in ('submitted', 'confirmed') or ${table.providerRef} is not null`
    ),
    // Polled means its polling age is known
    check(
      'conversions_polling_since_check',
      sql`${table.state} <> 'submitted' or ${table.pollingSince} is not null`
    ),
    uniqueIndex('conversions_idempotency_key')
      .on(table.customerId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    // A customer's conversions, newest first
    index('conversions_customer_created_idx').on(
      table.customerId,
      table.createdAt.desc(),
      table.id.desc()
    ),
    // How many went through lately (src/server/alerts)
    index('conversions_confirmed_idx')
      .on(sql`coalesce(${table.confirmedAt}, ${table.updatedAt})`)
      .where(sql`${table.state} = 'confirmed'`),
    // What the sweeper scans
    index('conversions_due_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.state} = 'submitted'`),
  ]
)
