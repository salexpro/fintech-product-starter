import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  OUTBOX_STATUSES,
  type OutboxStatus,
} from '../../../domain/outbox/events'
import { oneOf, rowVersion, timestamptz } from './columns'

/**
 * Events waiting for, or done with, their handler. A row is inserted in
 * the transaction that makes the change it describes. `id` is the order
 * of appending, and events of one aggregate are handled in that order.
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    /** UUIDv5 of aggregate, type and business key. Duplicates are dropped. */
    eventId: uuid('event_id').notNull().unique(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').$type<OutboxStatus>().notNull().default('pending'),
    /**
     * Times a handler run has started. A run is counted just before its
     * transaction opens, in a commit of its own, so a run that kills its
     * worker still counts. Being claimed is not an attempt.
     */
    attempts: integer('attempts').notNull().default(0),
    /**
     * Times a person put the event back after it died (requeueDead). It
     * only goes up, so the ops console can tell an event that died again
     * from the copy it showed before the requeue.
     */
    requeues: integer('requeues').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
    claimedBy: text('claimed_by'),
    claimedAt: timestamptz('claimed_at'),
    /**
     * When the handler run of the current claim started. Null while the
     * event is claimed but its handler has not started yet.
     */
    startedAt: timestamptz('started_at'),
    lastError: text('last_error'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    processedAt: timestamptz('processed_at'),
  },
  (table) => [
    check('outbox_events_status_check', oneOf(table.status, OUTBOX_STATUSES)),
    check('outbox_events_attempts_check', sql`${table.attempts} >= 0`),
    check('outbox_events_requeues_check', sql`${table.requeues} >= 0`),
    // A claim is recorded exactly while the event is being processed
    check(
      'outbox_events_claim_check',
      sql`(${table.status} = 'processing') = (${table.claimedBy} is not null and ${table.claimedAt} is not null)`
    ),
    // A handler run can only be under way for a claimed event
    check(
      'outbox_events_started_check',
      sql`${table.startedAt} is null or ${table.status} = 'processing'`
    ),
    // What a drain scans for work
    index('outbox_events_due_idx')
      .on(table.nextAttemptAt, table.id)
      .where(sql`${table.status} = 'pending'`),
    // "Is an earlier event of this aggregate unfinished?"
    index('outbox_events_unfinished_idx')
      .on(table.aggregateType, table.aggregateId, table.id)
      .where(sql`${table.status} <> 'done'`),
    // Claims to check for staleness
    index('outbox_events_claimed_idx')
      .on(table.claimedAt)
      .where(sql`${table.status} = 'processing'`),
  ]
)

/**
 * On and off switches an operator can flip without a deploy, such as
 * the emergency stop for the outbox. A missing row means off.
 */
export const systemSwitches = pgTable('system_switches', {
  key: text('key').primaryKey(),
  value: boolean('value').notNull().default(false),
  updatedBy: text('updated_by').notNull().default('system'),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  /**
   * The ops console sends it back when it sets a switch, so a change
   * made since the person looked is refused (see rowVersion).
   */
  version: rowVersion(),
})
