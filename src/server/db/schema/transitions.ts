import { sql } from 'drizzle-orm'
import { bigint, check, index, jsonb, pgTable, text } from 'drizzle-orm/pg-core'

import {
  AUDIT_ACTOR_TYPES,
  type AuditActorType,
} from '../../../domain/audit/types'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import type { Json } from '../../../domain/shared/json'
import { oneOf, timestamptz } from './columns'

/**
 * Every change of state of a record that moves through a state machine
 * (a transfer, an order, an identity check), one row per move, oldest
 * first by id. The first row of a record has no `from_state`.
 *
 * Append-only: a trigger in the state_transitions_guards migration
 * rejects UPDATE and DELETE. The customer's timeline and the ops detail
 * view both read from here.
 */
export const stateTransitions = pgTable(
  'state_transitions',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    /** The kind of record: transfer, order. The outbox uses the same names. */
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    /** Null for the first row of a record. */
    fromState: text('from_state'),
    toState: text('to_state').notNull(),
    /** Why, as a stable code such as SCREENING_HOLD. Never a sentence. */
    reason: text('reason'),
    /** Facts about this one move. Redacted before it is stored. */
    detail: jsonb('detail')
      .$type<{ [key: string]: Json }>()
      .notNull()
      .default({}),
    actorType: text('actor_type').$type<AuditActorType>().notNull(),
    actorId: text('actor_id'),
    requestId: text('request_id'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'state_transitions_actor_type_check',
      oneOf(table.actorType, AUDIT_ACTOR_TYPES)
    ),
    check(
      'state_transitions_reason_check',
      sql`${table.reason} is null or ${table.reason} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    // The timeline of one record, oldest first
    index('state_transitions_aggregate_idx').on(
      table.aggregateType,
      table.aggregateId,
      table.id
    ),
  ]
)
