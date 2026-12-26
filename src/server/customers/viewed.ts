import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import type { AuditAction } from '~domain/audit/types'
import { CUSTOMER_AGGREGATE_TYPE } from '~domain/customers/customer'
import { writeAudit } from '~server/audit/write'
import type { Executor } from '~server/db/client'
import { auditLog } from '~server/db/schema'

export const CUSTOMER_VIEWED = 'customers.customer.viewed' satisfies AuditAction

/**
 * Writes down that a member of staff opened the page of a customer, for the
 * day somebody asks who looked. It is everything about one person on one
 * page, and the only screen that finds a person by name.
 *
 * Once an hour for each member of staff: the page asks again while it is
 * open. Two first looks at the same moment can write two rows.
 */
export async function recordView(
  db: Executor,
  view: { customerId: string; viewerId: string; requestId: string }
): Promise<void> {
  const [seen] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, CUSTOMER_AGGREGATE_TYPE),
        eq(auditLog.entityId, view.customerId),
        eq(auditLog.action, CUSTOMER_VIEWED),
        eq(auditLog.actorId, view.viewerId),
        // The database wrote the time, so it says how long ago that is
        sql`${auditLog.at} > now() - interval '1 hour'`
      )
    )
    .limit(1)
  if (seen) return
  await writeAudit(db, {
    actor: { type: 'operator', id: view.viewerId },
    action: CUSTOMER_VIEWED,
    entity: { type: CUSTOMER_AGGREGATE_TYPE, id: view.customerId },
    severity: 'info',
    trigger: 'api',
    requestId: view.requestId,
  })
}
