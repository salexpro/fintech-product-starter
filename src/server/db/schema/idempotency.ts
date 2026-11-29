import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import {
  IDEMPOTENCY_STATUSES,
  type IdempotencyStatus,
} from '../../../domain/idempotency/rules'
import type { Json } from '../../../domain/shared/json'
import { oneOf, timestamptz } from './columns'

/**
 * One row per idempotency key: the request it belongs to and, once the
 * work is done, the response to give back on a replay. A key is unique
 * per namespace (the operation) and principal (who is asking), so two
 * customers can never collide and one key cannot be reused across
 * operations.
 */
export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    namespace: text('namespace').notNull(),
    principalId: text('principal_id').notNull(),
    key: uuid('key').notNull(),
    /** SHA-256 of method, path and canonical body. */
    requestHash: text('request_hash').notNull(),
    status: text('status')
      .$type<IdempotencyStatus>()
      .notNull()
      .default('pending'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body').$type<Json>(),
    /** The record the work created, checked again on every replay. */
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    unique('idempotency_records_scope_key').on(
      table.namespace,
      table.principalId,
      table.key
    ),
    check(
      'idempotency_records_status_check',
      oneOf(table.status, IDEMPOTENCY_STATUSES)
    ),
    check(
      'idempotency_records_request_hash_check',
      sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`
    ),
    // A response is stored exactly when the record is complete
    check(
      'idempotency_records_response_check',
      sql`(${table.status} = 'complete') = (${table.responseStatus} is not null)`
    ),
    // For the purge
    index('idempotency_records_expires_idx').on(table.expiresAt),
  ]
)
