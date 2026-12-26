import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core'

import { oneOf, timestamptz } from './columns'

/**
 * The demo database's own record: one row at most. `pnpm demo:seed`
 * writes it, and nothing else does, so its presence is what makes a
 * database the demo's. The nightly reset empties every other table and
 * refuses to run where this row is missing (src/server/demo/meta.ts).
 */
export const demoMetaTable = pgTable(
  'demo_meta',
  {
    /**
     * Always true. As the primary key, with the check below, it lets
     * the table hold a single row.
     */
    singleton: boolean('singleton').primaryKey().default(true),
    /** 1 when the database is set up, and one more after each reset. */
    epoch: integer('epoch').notNull().default(1),
    /** When `pnpm demo:seed` first set this database up. */
    seededAt: timestamptz('seeded_at').notNull(),
    /** When the last reset finished. Null until the first one. */
    resetAt: timestamptz('reset_at'),
  },
  (table) => [
    check('demo_meta_singleton_check', sql`${table.singleton}`),
    check('demo_meta_epoch_check', sql`${table.epoch} >= 1`),
  ]
)

/** The kinds of record a customer write makes, by the API's own names. */
export const DEMO_JOURNEY_RECORDS = [
  'transfer',
  'order',
  'conversion',
  'kyc_application',
  'kyb_application',
  // A visitor who started as a new customer (src/server/demo/visitor.ts)
  'customer',
  // Made by a member of staff on the integrations screens
  'api_key',
  'webhook_endpoint',
] as const
export type DemoJourneyRecord = (typeof DEMO_JOURNEY_RECORDS)[number]

/**
 * In demo mode, the journey each record a customer write made belongs
 * to: the browser that made it (src/server/demo/journeys.ts). A hold has
 * no row of its own: it belongs to the journey of its subject. A record
 * with no row belongs to no journey, as the demo world's do.
 *
 * Written and read in demo mode only. The record is named by its type
 * and id, with no foreign key, as a hold names its subject. The nightly
 * reset empties it with the records.
 */
export const demoJourneys = pgTable(
  'demo_journeys',
  {
    recordType: text('record_type').$type<DemoJourneyRecord>().notNull(),
    recordId: text('record_id').notNull(),
    /**
     * A SHA-256 hash of the journey id the browser holds, never the id
     * itself: what the table holds does not let anyone act as that
     * browser.
     */
    journey: text('journey').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.recordType, table.recordId] }),
    check(
      'demo_journeys_record_type_check',
      oneOf(table.recordType, DEMO_JOURNEY_RECORDS)
    ),
  ]
)

/**
 * What the demo's webhook sink received (src/server/demo/webhook-sink.ts).
 * In demo mode every delivery goes there, inside the app, and never to
 * the address an endpoint names. A row keeps the body, which is the
 * thin event and nothing else, and whether its signature checked out.
 */
export const demoWebhookReceipts = pgTable(
  'demo_webhook_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: uuid('delivery_id').notNull(),
    webhookId: text('webhook_id').notNull(),
    signatureChecked: boolean('signature_checked').notNull(),
    /** The status the sink answered with. */
    answered: integer('answered').notNull(),
    body: text('body').notNull(),
    receivedAt: timestamptz('received_at').notNull(),
  },
  (table) => [
    check(
      'demo_webhook_receipts_body_check',
      sql`char_length(${table.body}) <= 4096`
    ),
  ]
)
