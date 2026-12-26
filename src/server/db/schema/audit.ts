import { sql } from 'drizzle-orm'
import { bigint, check, index, jsonb, pgTable, text } from 'drizzle-orm/pg-core'

import type { Json } from '../../../domain/audit/redact'
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_SEVERITIES,
  AUDIT_TRIGGERS,
  type AuditActorType,
  type AuditSeverity,
  type AuditTrigger,
} from '../../../domain/audit/types'
import { oneOf, timestamptz } from './columns'

/**
 * Who did what to which record, and what it looked like before and
 * after. Append-only: a trigger in the audit_guards migration rejects
 * UPDATE and DELETE. Rows are ordered by id.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    at: timestamptz('at').notNull().defaultNow(),
    actorType: text('actor_type').$type<AuditActorType>().notNull(),
    actorId: text('actor_id'),
    /** area.thing.verb, such as ledger.journal.posted. */
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    severity: text('severity').$type<AuditSeverity>().notNull().default('info'),
    trigger: text('trigger').$type<AuditTrigger>().notNull(),
    requestId: text('request_id'),
    before: jsonb('before').$type<Json>(),
    after: jsonb('after').$type<Json>(),
  },
  (table) => [
    check(
      'audit_log_actor_type_check',
      oneOf(table.actorType, AUDIT_ACTOR_TYPES)
    ),
    check('audit_log_severity_check', oneOf(table.severity, AUDIT_SEVERITIES)),
    check('audit_log_trigger_check', oneOf(table.trigger, AUDIT_TRIGGERS)),
    // The trail of one record, oldest first
    index('audit_log_entity_idx').on(
      table.entityType,
      table.entityId,
      table.id
    ),
    index('audit_log_actor_idx').on(table.actorType, table.actorId, table.id),
    // What a member of staff did lately (src/server/approvals/alone.ts)
    index('audit_log_operator_at_idx')
      .on(table.actorId, table.at)
      .where(sql`${table.actorType} = 'operator'`),
  ]
)
