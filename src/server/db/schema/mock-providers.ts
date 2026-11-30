import { sql } from 'drizzle-orm'
import {
  check,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import {
  PROVIDER_KINDS,
  type ProviderKind,
} from '../../../domain/providers/kinds'
import type { Json } from '../../../domain/shared/json'
import { oneOf, timestamptz } from './columns'

/**
 * What the mock providers remember. This table exists only for the
 * mock adapters. Nothing of the product reads it, and a deployment
 * that runs real adapters leaves it empty.
 *
 * A real vendor keeps the things it was handed on its own side: the
 * transfer it accepted, the check it started. A mock has no side of
 * its own, so it keeps them here, one row per thing, under the
 * reference the mock gave it. One table for every mock, instead of one
 * each.
 *
 * `idempotency_key` is the key a caller sent with the call that made
 * the row. A vendor answers a repeated call under the same key with
 * what it made the first time, and the unique index is how the mocks
 * do the same.
 */
export const mockProviderRecords = pgTable(
  'mock_provider_records',
  {
    kind: text('kind').$type<ProviderKind>().notNull(),
    /** The mock's own id for the thing, as a vendor's would be. */
    reference: text('reference').notNull(),
    idempotencyKey: text('idempotency_key'),
    /** Whatever the mock needs to answer later. Plain JSON. */
    data: jsonb('data').$type<{ [key: string]: Json }>().notNull().default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.reference] }),
    check(
      'mock_provider_records_kind_check',
      oneOf(table.kind, PROVIDER_KINDS)
    ),
    // One record per key and kind. Calls without a key are not limited.
    uniqueIndex('mock_provider_records_idempotency_key')
      .on(table.kind, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ]
)
