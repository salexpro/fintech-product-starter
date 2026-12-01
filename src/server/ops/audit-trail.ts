import 'server-only'

import { and, desc, eq } from 'drizzle-orm'

import type {
  AuditActorType,
  AuditEntityType,
  AuditSeverity,
  AuditTrigger,
} from '~domain/audit/types'
import type { Permission } from '~domain/authz/permissions'
import { auditChanges, type AuditChange } from '~domain/ops/audit-summary'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { auditLog } from '~server/db/schema'

/** One row of a record's audit trail, ready for an API response. */
export interface AuditTrailEntry {
  /** The row's id, as text: it is a bigint. */
  id: string
  /** When, as an ISO time. */
  at: string
  actor: {
    type: AuditActorType
    /** A user id for a person, null for the system. */
    id: string | null
    /** The person's name, when an auth adapter was given and knows them. */
    name: string | null
  }
  /** What was done, as `area.thing.verb`. */
  action: string
  severity: AuditSeverity
  trigger: AuditTrigger
  /** Ties the row to a request and its log lines. */
  requestId: string | null
  /** The fields that are safe to show, before and after. */
  changes: AuditChange[]
}

export interface AuditTrailInput {
  /** The kind of record, such as `transfer`. */
  targetType: AuditEntityType
  targetId: string
  /**
   * What the caller's roles allow. The trail is read only with
   * `ops:audit:read`: it shows what every member of staff did.
   */
  permissions: readonly Permission[]
  /** Fills in the names of the people who acted. */
  auth?: AuthAdapter
  /** The most rows to return, the latest ones. 200 by default. */
  limit?: number
}

/** A record's trail, and whether older rows were left out. */
export interface AuditTrail {
  entries: AuditTrailEntry[]
  /** True when the record has more rows than `limit`. */
  truncated: boolean
}

/** The permission that reads the trail. */
export const AUDIT_TRAIL_PERMISSION = 'ops:audit:read' satisfies Permission

const PEOPLE: readonly AuditActorType[] = ['user', 'operator']

/**
 * The audit rows about one record, oldest first: who did what, how
 * serious it was, and a safe summary of what changed.
 *
 * Null for a caller without `ops:audit:read`. A detail screen is read
 * by roles that may not read the audit log, such as a reviewer, so the
 * route sends `auditTrail: null` to them and the screen leaves the
 * section out. The route's own permission is not enough.
 *
 * The summary is an allow list of plain fields (auditChanges in
 * src/domain/ops). Secrets are redacted before a row is written, and
 * the summary also leaves out provider answers, errors and anything
 * nested, so no role that reads it sees a raw payload.
 *
 * A record with more rows than `limit` gets its latest ones, with
 * `truncated` set.
 */
export async function auditTrail(
  db: Executor,
  input: AuditTrailInput
): Promise<AuditTrail | null> {
  if (!input.permissions.includes(AUDIT_TRAIL_PERMISSION)) return null
  const limit = input.limit ?? 200

  // One more than the limit, to know whether rows were left out
  const read = await db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, input.targetType),
        eq(auditLog.entityId, input.targetId)
      )
    )
    .orderBy(desc(auditLog.id))
    .limit(limit + 1)
  const truncated = read.length > limit
  const rows = read.slice(0, limit).reverse()

  const names = new Map<string, string | null>()
  const { auth } = input
  if (auth) {
    const ids = [
      ...new Set(
        rows.flatMap((row) =>
          PEOPLE.includes(row.actorType) && row.actorId ? [row.actorId] : []
        )
      ),
    ]
    const users = await Promise.all(ids.map((id) => auth.users.find(db, id)))
    ids.forEach((id, index) => names.set(id, users[index]?.name ?? null))
  }

  const entries = rows.map((row) => ({
    id: row.id.toString(),
    at: row.at.toISOString(),
    actor: {
      type: row.actorType,
      id: row.actorId,
      name: row.actorId ? (names.get(row.actorId) ?? null) : null,
    },
    action: row.action,
    severity: row.severity,
    trigger: row.trigger,
    requestId: row.requestId,
    changes: auditChanges(row.before, row.after),
  }))
  return { entries, truncated }
}
