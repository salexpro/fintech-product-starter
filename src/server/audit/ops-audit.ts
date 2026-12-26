import 'server-only'

import { and, desc, eq, gte, inArray, lt, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import {
  AUDIT_SEVERITIES,
  type AuditActorType,
  type AuditEntityType,
  type AuditSeverity,
} from '~domain/audit/types'
import { auditChanges, peopleIn } from '~domain/ops/audit-summary'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { auditLog } from '~server/db/schema'
import type {
  auditEntrySchema,
  auditEntrySummarySchema,
} from '~server/http/contracts/ops-system'
import { ApiProblem } from '~server/http/problem'
import { changesWithPeople } from '~server/ops/audit-trail'
import { auditRowNotAboutViewer } from '~server/ops/own-records'
import { namesOf } from '~server/outbox/ops-shared'

import { decodeRowCursor, encodeRowCursor } from './ops-cursor'
import { recordRef } from './ops-links'

/**
 * What the ops console reads of the audit log, for the routes under
 * /api/ops/v1/audit. It only reads: the log cannot be changed.
 *
 * A row's `before` and `after` never leave as they are. They go through
 * auditChanges (src/domain/ops/audit-summary.ts), the allow list of
 * plain fields a record's audit trail shows, so no provider answer,
 * error or nested value reaches a screen.
 *
 * A row about the person asking's own customer records is left out,
 * and its page answers 404 (auditRowNotAboutViewer): a member of staff
 * who is also a customer never reads what ops wrote about them.
 */

export type AuditEntrySummaryBody = z.input<typeof auditEntrySummarySchema>
export type AuditEntryBody = z.input<typeof auditEntrySchema>

type AuditRow = typeof auditLog.$inferSelect

export const AUDIT_PAGE_SIZE = 50

const AUDIT_LIST = 'audit'

const PEOPLE: readonly AuditActorType[] = ['user', 'operator']

export interface AuditFilters {
  actorType?: AuditActorType
  actorId?: string
  action?: string
  targetType?: AuditEntityType
  targetId?: string
  /** This severity and the ones above it. */
  minSeverity?: AuditSeverity
  /** At or after. */
  from?: Date
  /** Before. */
  to?: Date
}

/** The id the cursor names, or null for one this did not write. */
export function decodeAuditCursor(text: string): bigint | null {
  return decodeRowCursor(text, AUDIT_LIST)
}

async function peopleNames(
  db: Executor,
  auth: AuthAdapter,
  rows: readonly AuditRow[],
  /** Others whose names are needed too. */
  others: readonly string[] = []
) {
  return namesOf(db, auth, [
    ...rows.flatMap((row) =>
      PEOPLE.includes(row.actorType) && row.actorId ? [row.actorId] : []
    ),
    ...others,
  ])
}

function summaryOf(
  row: AuditRow,
  names: Map<string, string | null>
): AuditEntrySummaryBody {
  return {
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
    target: recordRef(row.entityType, row.entityId),
  }
}

/**
 * One page of the log, newest first: in the order rows were written,
 * which is their id. Every filter narrows the page. The cursor is the
 * id of the page's last row, and the next page starts below it.
 */
export async function listAuditEntries(
  db: Executor,
  input: AuditFilters & {
    cursor: bigint | null
    limit: number
    auth: AuthAdapter
    /** The person asking. Rows about their own records are left out. */
    viewerId: string
  }
): Promise<{ entries: AuditEntrySummaryBody[]; nextCursor: string | null }> {
  const a = auditLog
  const conditions: SQL[] = [auditRowNotAboutViewer(input.viewerId)]
  if (input.actorType) conditions.push(eq(a.actorType, input.actorType))
  if (input.actorId) conditions.push(eq(a.actorId, input.actorId))
  if (input.action) conditions.push(eq(a.action, input.action))
  if (input.targetType) conditions.push(eq(a.entityType, input.targetType))
  if (input.targetId) conditions.push(eq(a.entityId, input.targetId))
  if (input.minSeverity) {
    const from = AUDIT_SEVERITIES.indexOf(input.minSeverity)
    conditions.push(inArray(a.severity, AUDIT_SEVERITIES.slice(from)))
  }
  if (input.from) conditions.push(gte(a.at, input.from))
  if (input.to) conditions.push(lt(a.at, input.to))
  if (input.cursor !== null) conditions.push(lt(a.id, input.cursor))

  const rows = await db
    .select()
    .from(a)
    .where(and(...conditions))
    .orderBy(desc(a.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const names = await peopleNames(db, input.auth, page)

  const last = page.at(-1)
  return {
    entries: page.map((row) => summaryOf(row, names)),
    nextCursor:
      rows.length > input.limit && last
        ? encodeRowCursor({ id: last.id, at: last.at }, AUDIT_LIST)
        : null,
  }
}

/**
 * One row, with the safe summary of what changed. 404 when there is
 * none, and for one about the person asking's own records.
 */
export async function auditEntryView(
  db: Executor,
  input: { id: bigint; auth: AuthAdapter; viewerId: string }
): Promise<AuditEntryBody> {
  const [row] = await db
    .select()
    .from(auditLog)
    .where(
      and(eq(auditLog.id, input.id), auditRowNotAboutViewer(input.viewerId))
    )
  if (!row) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no audit row with this id.',
    })
  }
  const changes = auditChanges(row.before, row.after)
  const names = await peopleNames(db, input.auth, [row], peopleIn(changes))
  return {
    ...summaryOf(row, names),
    ...changesWithPeople(changes, (id) => names.get(id) ?? null),
  }
}
