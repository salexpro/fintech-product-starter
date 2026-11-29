import 'server-only'

import { redact } from '~domain/audit/redact'
import type { AuditEntry } from '~domain/audit/types'
import type { Executor } from '~server/db/client'
import { auditLog } from '~server/db/schema'

export type AuditRow = typeof auditLog.$inferSelect

/**
 * Adds a row to the audit log. Pass the transaction that makes the
 * change, so the row exists exactly when the change does.
 *
 * `before` and `after` are redacted on the way in. The log cannot be
 * edited afterwards, so a secret must never reach it.
 */
export async function writeAudit(
  db: Executor,
  entry: AuditEntry
): Promise<AuditRow> {
  const [row] = await db
    .insert(auditLog)
    .values({
      actorType: entry.actor.type,
      actorId: entry.actor.id ?? null,
      action: entry.action,
      entityType: entry.entity.type,
      entityId: entry.entity.id,
      severity: entry.severity ?? 'info',
      trigger: entry.trigger,
      requestId: entry.requestId ?? null,
      before: entry.before === undefined ? null : redact(entry.before),
      after: entry.after === undefined ? null : redact(entry.after),
    })
    .returning()
  return row
}
