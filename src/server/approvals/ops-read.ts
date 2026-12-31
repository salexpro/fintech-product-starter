import 'server-only'

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  min,
  ne,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { z } from 'zod'

import { approvalCopy } from '~domain/approvals/copy'
import { APPROVAL_DECIDE_PERMISSION } from '~domain/approvals/gate'
import { APPROVAL_AGGREGATE } from '~domain/approvals/request'
import { can } from '~domain/authz/permissions'
import { ROLES } from '~domain/authz/roles'
import type { TimelineDescription } from '~domain/shared/timeline'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import { findHold } from '~server/compliance/holds'
import { holdFindingOf } from '~server/compliance/ops'
import type { Executor } from '~server/db/client'
import { approvalRequests, userRoles } from '~server/db/schema'
import type {
  ApprovalListFilter,
  approvalSchema,
  approvalSummarySchema,
} from '~server/http/contracts/ops-approvals'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { customerNames, usersById } from '~server/ops/people'
import { timelineOf, toTimeline } from '~server/transitions'
import type { DeclarationReader } from '~server/travel-rule/declared'

import {
  approvalActions,
  approvalNotFound,
  type ApprovalViewer,
} from './decide'
import { approvalAmount, askOf, type ApprovalRow } from './store'

/** What the ops console reads of the requests for a second person. */

export type ApprovalBody = z.input<typeof approvalSchema>
type SummaryBody = z.input<typeof approvalSummarySchema>
type NameOf = (id: string) => string | null

const PAGE_SIZE = 25

/** What each request is about, by name: a customer, or a user for a role. */
async function aboutNames(
  db: Executor,
  auth: AuthAdapter,
  rows: readonly ApprovalRow[],
  nameOf: NameOf
): Promise<(row: ApprovalRow) => string | null> {
  const customerNameOf = await customerNames(
    db,
    auth,
    rows.map((row) => row.customerId)
  )
  return (row) =>
    row.customerId === null
      ? nameOf(row.aboutUserId)
      : customerNameOf(row.customerId)
}

function summaryOf(
  row: ApprovalRow,
  nameOf: NameOf,
  aboutName: string | null
): SummaryBody {
  return {
    id: row.id,
    state: row.state,
    action: row.action,
    title: approvalCopy(askOf(row)).title,
    asset: row.asset,
    amount: approvalAmount(row),
    customerId: row.customerId,
    aboutName,
    requestedBy: { id: row.requestedBy, name: nameOf(row.requestedBy) },
    requestedAt: row.requestedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    version: row.version,
  }
}

const listName = (filter: ApprovalListFilter) => `approvals:${filter}`

/** One page of the requests, without those about the viewer's own money. */
export async function listApprovals(
  db: Executor,
  input: {
    filter?: ApprovalListFilter
    cursor?: string
    limit?: number
    viewerId: string
    auth: AuthAdapter
  }
): Promise<{ approvals: SummaryBody[]; nextCursor: string | null }> {
  const { filter = 'pending', limit = PAGE_SIZE } = input
  const t = approvalRequests
  const queue = filter === 'pending'
  const sortAt = queue ? t.requestedAt : t.closedAt
  const conditions: SQL[] = [
    queue ? eq(t.state, 'pending') : ne(t.state, 'pending'),
    notOwnedBy(input.viewerId, t.customerId),
  ]
  if (input.cursor !== undefined) {
    const cursor = decodeCursor(input.cursor, listName(filter))
    if (!cursor) {
      throw new ApiProblem({
        status: 422,
        code: API_ERROR_CODES.validation_failed,
        detail: 'The request is not valid.',
        errors: [
          {
            path: 'cursor',
            message:
              'Not a cursor of this list. Start again from the first page.',
          },
        ],
      })
    }
    const after = sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
    conditions.push(
      queue
        ? sql`(${sortAt}, ${t.id}) > ${after}`
        : sql`(${sortAt}, ${t.id}) < ${after}`
    )
  }
  const rows = await db
    .select()
    .from(t)
    .where(and(...conditions))
    .orderBy(...(queue ? [asc(sortAt), asc(t.id)] : [desc(sortAt), desc(t.id)]))
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const users = await usersById(
    db,
    input.auth,
    page.flatMap((row) => [row.requestedBy, row.aboutUserId])
  )
  const nameOf: NameOf = (id) => users.get(id)?.name ?? null
  const aboutNameOf = await aboutNames(db, input.auth, page, nameOf)
  const last = page.at(-1)
  const lastAt = last && (queue ? last.requestedAt : last.closedAt)
  return {
    approvals: page.map((row) => summaryOf(row, nameOf, aboutNameOf(row))),
    nextCursor:
      rows.length > limit && last && lastAt
        ? encodeCursor({ at: lastAt, id: last.id }, listName(filter))
        : null,
  }
}

/** How many requests wait, as the list counts them. */
export async function countPendingApprovals(
  db: Executor,
  viewerId: string
): Promise<{ waiting: number; oldestAt: Date | null }> {
  const t = approvalRequests
  const [row] = await db
    .select({ waiting: count(), oldestAt: min(t.requestedAt) })
    .from(t)
    .where(and(eq(t.state, 'pending'), notOwnedBy(viewerId, t.customerId)))
  return { waiting: row.waiting, oldestAt: row.oldestAt ?? null }
}

/** A request by its id, or 404, also for one about the viewer's money. */
export async function findApproval(
  db: Executor,
  approvalId: string,
  viewerId: string
): Promise<ApprovalRow> {
  const [row] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, approvalId),
        notOwnedBy(viewerId, approvalRequests.customerId)
      )
    )
  if (!row) throw approvalNotFound()
  return row
}

const APPROVER_ROLES = ROLES.filter((role) =>
  can([role], APPROVAL_DECIDE_PERMISSION)
)

/** Whether anyone could approve this request at all. */
async function someoneCanApprove(
  db: Executor,
  row: ApprovalRow
): Promise<boolean> {
  const [other] = await db
    .select({ id: userRoles.userId })
    .from(userRoles)
    .where(
      and(
        inArray(userRoles.role, APPROVER_ROLES),
        notInArray(userRoles.userId, [row.requestedBy, row.aboutUserId])
      )
    )
    .limit(1)
  return other !== undefined
}

/** Why the payment was held that a request would release. */
async function heldFor(
  db: Executor,
  row: ApprovalRow,
  reader: DeclarationReader
): Promise<ApprovalBody['hold']> {
  if (
    row.subjectType !== 'screening_hold' ||
    !reader.permissions.includes('ops:holds:read')
  ) {
    return null
  }
  const hold = await findHold(db, row.subjectId)
  return hold && holdFindingOf(db, hold, reader)
}

/** Everything the page of a request shows. */
export async function approvalView(
  db: Executor,
  input: {
    row: ApprovalRow
    auth: AuthAdapter
    viewer: ApprovalViewer
    now: Date
    answers: 'read' | 'write'
  }
): Promise<ApprovalBody> {
  const { row, auth, viewer, now, answers } = input
  const users = await usersById(db, auth, [
    row.requestedBy,
    row.closedBy,
    row.aboutUserId,
  ])
  const nameOf: NameOf = (id) => users.get(id)?.name ?? null
  const aboutNameOf = await aboutNames(db, auth, [row], nameOf)
  const copy = approvalCopy(askOf(row))
  const about = users.get(row.aboutUserId)
  const moves = await timelineOf(db, APPROVAL_AGGREGATE, row.id)
  return {
    ...summaryOf(row, nameOf, aboutNameOf(row)),
    effect: copy.effect,
    noteLabel: copy.note,
    warning: copy.warning,
    because: copy.because,
    subject: { type: row.subjectType, id: row.subjectId },
    hold: await heldFor(db, row, {
      permissions: viewer.permissions,
      answers,
    }),
    about: {
      userId: row.aboutUserId,
      name: about?.name ?? null,
      email: about?.email ?? null,
    },
    closedBy: row.closedBy
      ? { id: row.closedBy, name: nameOf(row.closedBy) }
      : null,
    lapseReason: row.lapseReason,
    someoneCanApprove:
      row.state !== 'pending' || (await someoneCanApprove(db, row)),
    timeline: toTimeline(moves, (move): TimelineDescription => {
      const by = move.actorId
        ? `By ${nameOf(move.actorId) ?? move.actorId}.`
        : undefined
      switch (move.toState) {
        case 'pending':
          return {
            state: 'pending',
            title: 'Asked for a second person',
            description: by,
            tone: row.state === 'pending' ? 'attention' : 'done',
          }
        case 'approved':
          return {
            state: 'approved',
            title: 'Approved, and done',
            description: by,
            tone: 'done',
          }
        case 'declined':
          return {
            state: 'declined',
            title: 'Declined',
            description: by,
            tone: 'failed',
          }
        case 'withdrawn':
          return {
            state: 'withdrawn',
            title: 'Withdrawn',
            description: by,
            tone: 'failed',
          }
        default:
          return {
            state: move.toState,
            title: 'Lapsed',
            description:
              move.reason === 'EXPIRED'
                ? 'Nobody decided in time.'
                : 'The record changed first.',
            tone: 'failed',
          }
      }
    }),
    actions: await approvalActions(db, row, viewer, now),
    auditTrail: await auditTrail(db, {
      targetType: 'approval_request',
      targetId: row.id,
      permissions: viewer.permissions,
      auth,
    }),
  }
}
