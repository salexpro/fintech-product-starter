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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  ALERT_CHECKS,
  type AlertCheck,
  type Problem,
} from '../../../domain/alerts/checks'
import {
  ALERT_MESSAGE_KINDS,
  type AlertMessageKind,
} from '../../../domain/alerts/words'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { oneOf, rowVersion, timestamptz } from './columns'

// Who is told when money stops moving, and about what. Alerts are about
// the platform: nothing here names a customer, a record or an amount.
// Every time here is written from the app's clock. See docs/alerts.md.

/**
 * A problem somebody is told about. It is open until the problem is
 * gone, and a problem has one open alert at a time, however many runs of
 * background work find it.
 */
export const alerts = pgTable(
  'alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    check: text('check_name').$type<AlertCheck>().notNull(),
    /** What of it: the key of a switch, a flow, a queue. */
    subject: text('subject').notNull(),
    /** What the words are made of, as of the last look that found it. */
    facts: jsonb('facts').$type<Problem['facts']>().notNull(),
    /** Since when it is so, as far as the app can tell. */
    since: timestamptz('since'),
    openedAt: timestamptz('opened_at').notNull(),
    /** Since when it has not been found. It is over after a while of that. */
    clearSince: timestamptz('clear_since'),
    closedAt: timestamptz('closed_at'),
    /** The user who said "I'm on it". That ends nothing. */
    takenBy: text('taken_by'),
    takenAt: timestamptz('taken_at'),
    /** When it is said again. */
    remindAt: timestamptz('remind_at').notNull(),
    /**
     * What much more of it counts from, for a check that counts its records:
     * how many there were when it was last said, or what was left of them
     * since. Never shown: a count could give away that one of them is the
     * reader's own.
     */
    toldSize: integer('told_size'),
    version: rowVersion(),
  },
  (table) => [
    check('alerts_check_name_check', oneOf(table.check, ALERT_CHECKS)),
    check(
      'alerts_subject_check',
      sql`${table.subject} ~ '^[a-z][a-z0-9_.:]{0,159}$'`
    ),
    check(
      'alerts_taken_check',
      sql`(${table.takenBy} is null) = (${table.takenAt} is null)`
    ),
    check(
      'alerts_closed_check',
      sql`${table.closedAt} is null or ${table.closedAt} >= ${table.openedAt}`
    ),
    // One open alert for each problem
    uniqueIndex('alerts_open_key')
      .on(table.check, table.subject)
      .where(sql`${table.closedAt} is null`),
    // The past ones, newest first
    index('alerts_closed_idx')
      .on(table.closedAt.desc(), table.id.desc())
      .where(sql`${table.closedAt} is not null`),
  ]
)

/**
 * What was said about an alert, and whether it got out. A row is written
 * with the change it tells about and sent right after, by the watch
 * itself: the outbox may be what has stopped.
 */
export const alertMessages = pgTable(
  'alert_messages',
  {
    /** The order they are sent in. */
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    alertId: uuid('alert_id')
      .notNull()
      .references(() => alerts.id),
    kind: text('kind').$type<AlertMessageKind>().notNull(),
    /** The text as it leaves the app. */
    text: text('text').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at').notNull(),
    /** Null until the channel took it. */
    sentAt: timestamptz('sent_at'),
    /** Why the last try failed, as a code. Never what the channel said. */
    lastError: text('last_error'),
  },
  (table) => [
    check('alert_messages_kind_check', oneOf(table.kind, ALERT_MESSAGE_KINDS)),
    check('alert_messages_attempts_check', sql`${table.attempts} >= 0`),
    check(
      'alert_messages_last_error_check',
      sql`${table.lastError} is null or ${table.lastError} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    // It is said once that something began, and once that it is over
    uniqueIndex('alert_messages_once_key')
      .on(table.alertId, table.kind)
      .where(sql`${table.kind} <> 'reminder'`),
    index('alert_messages_alert_idx').on(table.alertId, table.id),
    index('alert_messages_unsent_idx')
      .on(table.id)
      .where(sql`${table.sentAt} is null`),
  ]
)

/**
 * The jobs of background work that failed lately. One that goes well has no
 * row, so on most days there is none.
 */
export const failingJobs = pgTable('failing_jobs', {
  name: text('name').primaryKey(),
  /** Its first failure, with never ten minutes without one since. */
  since: timestamptz('since').notNull(),
  /** Its latest failure. */
  lastAt: timestamptz('last_at').notNull(),
})

/** Where the watch stands. One row, which a run holds while it looks. */
export const alertWatch = pgTable(
  'alert_watch',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    /** Since when the app watches at all. */
    watchingSince: timestamptz('watching_since').notNull(),
    /** The last look that came to its end. */
    checkedAt: timestamptz('checked_at'),
    /** A run before then does not look. */
    nextCheckAt: timestamptz('next_check_at').notNull(),
    /** When a scheduled run of background work last came to its end. */
    scheduledRunAt: timestamptz('scheduled_run_at'),
    /**
     * When the ledger was last added up to the end, and whether it did. With
     * the ledger in TigerBeetle nobody does: ledger_sweep.compared_at counts.
     */
    ledgerProvenAt: timestamptz('ledger_proven_at'),
    ledgerAddsUp: boolean('ledger_adds_up').notNull().default(true),
    /** The last call to the watcher outside that was answered. */
    heartbeatAt: timestamptz('heartbeat_at'),
  },
  (table) => [check('alert_watch_singleton_check', sql`${table.singleton}`)]
)
