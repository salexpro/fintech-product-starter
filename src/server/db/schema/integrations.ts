import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  API_KEY_NAME_MAX,
  API_KEY_SCOPES,
  type ApiKeyScope,
} from '../../../domain/integrations/api-keys'
import { WEBHOOK_URL_MAX } from '../../../domain/integrations/webhook-url'
import {
  WEBHOOK_DELIVERY_STATES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_OUTCOMES,
  type WebhookDeliveryState,
  type WebhookEndpointStatus,
  type WebhookEventType,
  type WebhookOutcome,
} from '../../../domain/integrations/webhooks'
import type { AssetCode } from '../../../domain/money/assets'
import {
  TRANSFER_DISPLAY_STATES,
  type TransferDisplayState,
} from '../../../domain/transfers/display'
import { assets } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { transfers } from './transfers'

/**
 * A time kept to the millisecond, for the columns a list is paged by:
 * the cursor carries the time through JavaScript, which holds no more.
 */
const timestampMs = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date', precision: 3 })

/** The body of a CHECK that every item of a text array is in a list. */
const allOf = (
  column: Parameters<typeof oneOf>[0],
  values: readonly string[]
) =>
  sql`cardinality(${column}) >= 1 and ${column} <@ ${sql.raw(
    `array[${values.map((value) => `'${value}'`).join(', ')}]::text[]`
  )}`

/**
 * Keys another system of the business reads the partner API with. The
 * secret is never kept: only a SHA-256 hash of it, which is enough to
 * check a secret of 256 random bits and no use for making one.
 *
 * During a rotation the old hash stays in `previous_secret_hash` until
 * `previous_valid_until`, and the key works with either secret.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** `ak_` and twelve letters and digits. Shown, and opens nothing. */
    prefix: text('prefix').notNull().unique(),
    /** SHA-256 of the secret, in hexadecimal. */
    secretHash: text('secret_hash').notNull(),
    previousSecretHash: text('previous_secret_hash'),
    previousValidUntil: timestamptz('previous_valid_until'),
    scopes: text('scopes').array().$type<ApiKeyScope[]>().notNull(),
    /** The member of staff who made it. */
    createdBy: text('created_by').notNull(),
    createdAt: timestampMs('created_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    /** The key of the request that made it (ADR 0005, layer three). */
    idempotencyKey: text('idempotency_key'),
    version: rowVersion(),
  },
  (table) => [
    check(
      'api_keys_name_check',
      sql`char_length(${table.name}) between 1 and ${sql.raw(String(API_KEY_NAME_MAX))}`
    ),
    check('api_keys_prefix_check', sql`${table.prefix} ~ '^ak_[a-z0-9]{12}$'`),
    check(
      'api_keys_secret_hash_check',
      sql`${table.secretHash} ~ '^[0-9a-f]{64}$' and (${table.previousSecretHash} is null or ${table.previousSecretHash} ~ '^[0-9a-f]{64}$')`
    ),
    check(
      'api_keys_previous_check',
      sql`(${table.previousSecretHash} is null) = (${table.previousValidUntil} is null)`
    ),
    check('api_keys_scopes_check', allOf(table.scopes, API_KEY_SCOPES)),
    uniqueIndex('api_keys_idempotency_key')
      .on(table.createdBy, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    index('api_keys_created_idx').on(table.createdAt.desc(), table.id.desc()),
  ]
)

/**
 * When a key was last used, apart from the key's row: a write here does
 * not move the key's version, so a key in steady use can still be
 * revoked from a page that was loaded a minute ago. Written at most
 * once a minute for each key.
 */
export const apiKeyUses = pgTable('api_key_uses', {
  keyId: uuid('key_id')
    .primaryKey()
    .references(() => apiKeys.id),
  lastUsedAt: timestamptz('last_used_at').notNull(),
})

/**
 * What happened to a transfer, as another system is told it: one row
 * per transfer and type, written once by the outbox handler that
 * announces it (src/server/integrations/events.ts).
 *
 * `position` is the order of the events list. Rows get it under one
 * lock, held to the commit, so a row with a lower position is never
 * committed after a reader has seen a higher one: a system that pages
 * through with a cursor never skips one.
 */
export const integrationEvents = pgTable(
  'integration_events',
  {
    /** The id of the outbox event that announced it, and `webhook-id`. */
    id: uuid('id').primaryKey(),
    position: bigint('position', { mode: 'bigint' })
      .notNull()
      .unique()
      .generatedAlwaysAsIdentity(),
    type: text('type').$type<WebhookEventType>().notNull(),
    transferId: uuid('transfer_id')
      .notNull()
      .references(() => transfers.id),
    customerId: uuid('customer_id').notNull(),
    /** The state a customer is shown, never the product's own. */
    state: text('state').$type<TransferDisplayState>().notNull(),
    amount: minorUnits('amount').notNull(),
    asset: text('asset')
      .$type<AssetCode>()
      .notNull()
      .references(() => assets.code),
    occurredAt: timestampMs('occurred_at').notNull(),
  },
  (table) => [
    check(
      'integration_events_type_check',
      oneOf(table.type, WEBHOOK_EVENT_TYPES)
    ),
    check(
      'integration_events_state_check',
      oneOf(table.state, TRANSFER_DISPLAY_STATES)
    ),
    uniqueIndex('integration_events_transfer_type').on(
      table.transferId,
      table.type
    ),
    // The events of one customer, then their deliveries by the index
    // on event_id: the records the console keeps from a member of staff
    // who is that customer (src/server/ops/own-records.ts)
    index('integration_events_customer_idx').on(table.customerId),
  ]
)

/**
 * Where webhooks go. The signing secret is kept encrypted
 * (src/server/integrations/secret-box.ts), since signing needs it
 * whole. During a rotation the old one is kept too, until
 * `previous_secret_until`, and every webhook is signed with both.
 */
export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    url: text('url').notNull(),
    eventTypes: text('event_types')
      .array()
      .$type<WebhookEventType[]>()
      .notNull(),
    secretBox: text('secret_box').notNull(),
    previousSecretBox: text('previous_secret_box'),
    previousSecretUntil: timestamptz('previous_secret_until'),
    status: text('status')
      .$type<WebhookEndpointStatus>()
      .notNull()
      .default('active'),
    createdBy: text('created_by').notNull(),
    createdAt: timestampMs('created_at').notNull().defaultNow(),
    idempotencyKey: text('idempotency_key'),
    version: rowVersion(),
  },
  (table) => [
    check(
      'webhook_endpoints_url_check',
      sql`${table.url} like 'https://%' and char_length(${table.url}) <= ${sql.raw(String(WEBHOOK_URL_MAX))}`
    ),
    check(
      'webhook_endpoints_event_types_check',
      allOf(table.eventTypes, WEBHOOK_EVENT_TYPES)
    ),
    check(
      'webhook_endpoints_status_check',
      oneOf(table.status, WEBHOOK_ENDPOINT_STATUSES)
    ),
    check(
      'webhook_endpoints_previous_check',
      sql`(${table.previousSecretBox} is null) = (${table.previousSecretUntil} is null)`
    ),
    uniqueIndex('webhook_endpoints_idempotency_key')
      .on(table.createdBy, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    index('webhook_endpoints_created_idx').on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  ]
)

/**
 * One event for one endpoint. It is tried until it is delivered or its
 * last try fails, and a person can send it again after either.
 *
 * `tries` counts the tries of the current round, which a Send again
 * starts. `sends` counts the outbox events queued for it, and keys the
 * next one, so each is new and a stale one is told apart.
 */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => integrationEvents.id),
    state: text('state')
      .$type<WebhookDeliveryState>()
      .notNull()
      .default('waiting'),
    tries: integer('tries').notNull().default(0),
    sends: integer('sends').notNull().default(0),
    /** When the next try is due, on the app's clock. Null once it ended. */
    nextAttemptAt: timestamptz('next_attempt_at'),
    createdAt: timestampMs('created_at').notNull().defaultNow(),
    finishedAt: timestamptz('finished_at'),
    version: rowVersion(),
  },
  (table) => [
    check(
      'webhook_deliveries_state_check',
      oneOf(table.state, WEBHOOK_DELIVERY_STATES)
    ),
    check(
      'webhook_deliveries_counts_check',
      sql`${table.tries} >= 0 and ${table.sends} >= 0`
    ),
    check(
      'webhook_deliveries_waiting_check',
      sql`(${table.state} = 'waiting') = (${table.nextAttemptAt} is not null)`
    ),
    uniqueIndex('webhook_deliveries_endpoint_event').on(
      table.endpointId,
      table.eventId
    ),
    // The deliveries of one event, which the unique index above, led by
    // the endpoint, does not find (src/server/ops/own-records.ts)
    index('webhook_deliveries_event_idx').on(table.eventId),
    index('webhook_deliveries_endpoint_idx').on(
      table.endpointId,
      table.createdAt.desc(),
      table.id.desc()
    ),
    index('webhook_deliveries_due_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.state} = 'waiting'`),
  ]
)

/**
 * Every try of a delivery: when, how long it took, the status and a
 * short reason. Never what the endpoint answered: a URL can lead to a
 * page a person should not read through the console.
 */
export const webhookAttempts = pgTable(
  'webhook_attempts',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => webhookDeliveries.id),
    outcome: text('outcome').$type<WebhookOutcome>().notNull(),
    statusCode: integer('status_code'),
    durationMs: integer('duration_ms').notNull(),
    /** Whether the old secret signed it too, during a rotation. */
    twoSignatures: boolean('two_signatures').notNull(),
    at: timestamptz('at').notNull(),
  },
  (table) => [
    check(
      'webhook_attempts_outcome_check',
      oneOf(table.outcome, WEBHOOK_OUTCOMES)
    ),
    check(
      'webhook_attempts_status_check',
      sql`${table.statusCode} is null or ${table.statusCode} between 100 and 599`
    ),
    check('webhook_attempts_duration_check', sql`${table.durationMs} >= 0`),
    index('webhook_attempts_delivery_idx').on(table.deliveryId, table.id),
  ]
)
