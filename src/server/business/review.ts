import 'server-only'

import { and, asc, count, desc, eq, min, ne, sql, type SQL } from 'drizzle-orm'

import {
  KYB_REJECT_REASONS,
  UNTOUCHED_DEADLINE_MS,
  type BusinessApplicationState,
  type KybApproveReason,
  type KybChangeRequest,
  type KybRejectReason,
} from '~domain/business/application'
import { BUSINESS_ERROR_CODES } from '~domain/business/errors'
import {
  kybActionGate,
  kybGateMessage,
  type KybActionAnswer,
} from '~domain/business/ops-gate'
import { isOwnRecord } from '~domain/ops/gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import { accessOf } from '~server/authz/roles'
import { verifyCustomer } from '~server/customers/changes'
import type { Executor, Tx } from '~server/db/client'
import { customers, kybApplications, kybSendings } from '~server/db/schema'
import {
  journeyCheckOf,
  otherTourProblem,
  type JourneyCaller,
} from '~server/demo/journeys'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import type { RouteAuditEntry } from '~server/http/define-route'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'

import {
  businessApplicationById,
  moveBusinessApplication,
  type BusinessApplication,
  type BusinessSending,
} from './applications'
import { findingsOf, type BusinessApplicationWithUser } from './view'

/** What a list shows: one state, or every application. */
export type KybListFilter = BusinessApplicationState | 'all'

/** Applications per page, when the request does not say. */
export const KYB_PAGE_SIZE = 25

const listName = (filter: KybListFilter) => `kyb:${filter}`

/** The cursor, or null for one this server did not write for this list. */
export const decodeKybCursor = (text: string, filter: KybListFilter) =>
  decodeCursor(text, listName(filter))

/**
 * One page of the applications this viewer may see: in review the
 * longest waiting first, and any other list the newest first. The
 * viewer's own application is never in it. Sorted and compared to the
 * millisecond, which is what a cursor keeps, as the identity reviews are
 * (src/server/onboarding/review.ts).
 */
export async function listBusinessApplications(
  db: Executor,
  input: {
    filter: KybListFilter
    id: string | null
    cursor: { at: Date; id: string } | null
    limit: number
    viewerId: string
  }
): Promise<{
  rows: (BusinessApplicationWithUser & { sending: BusinessSending | null })[]
  nextCursor: string | null
}> {
  const { filter, cursor, limit } = input
  const t = kybApplications
  const queue = filter === 'in_review'
  const sortAt = sql`date_trunc('milliseconds', ${queue ? t.updatedAt : t.createdAt})`

  const conditions: SQL[] = [ne(customers.userId, input.viewerId)]
  if (filter !== 'all') conditions.push(eq(t.state, filter))
  if (input.id) conditions.push(eq(t.id, input.id))
  if (cursor) {
    const after = sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
    conditions.push(
      queue
        ? sql`(${sortAt}, ${t.id}) > ${after}`
        : sql`(${sortAt}, ${t.id}) < ${after}`
    )
  }
  const rows = await db
    .select({ application: t, userId: customers.userId, sending: kybSendings })
    .from(t)
    .innerJoin(customers, eq(customers.id, t.customerId))
    // The last sending, never the applicant's draft of the next one
    .leftJoin(
      kybSendings,
      and(
        eq(kybSendings.applicationId, t.id),
        eq(kybSendings.submission, t.submissions)
      )
    )
    .where(and(...conditions))
    .orderBy(
      ...(queue
        ? [sql`${sortAt} asc`, asc(t.id)]
        : [sql`${sortAt} desc`, desc(t.id)])
    )
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)?.application
  return {
    rows: page,
    nextCursor:
      rows.length > limit && last
        ? encodeCursor(
            { at: queue ? last.updatedAt : last.createdAt, id: last.id },
            listName(filter)
          )
        : null,
  }
}

/** The applications in review, counted as the queue lists them. */
export async function countBusinessReviews(
  db: Executor,
  viewerId: string
): Promise<{ waiting: number; oldestAt: Date | null }> {
  const [row] = await db
    .select({ waiting: count(), oldestAt: min(kybApplications.updatedAt) })
    .from(kybApplications)
    .innerJoin(customers, eq(customers.id, kybApplications.customerId))
    .where(
      and(
        eq(kybApplications.state, 'in_review'),
        ne(customers.userId, viewerId)
      )
    )
  return { waiting: row.waiting, oldestAt: row.oldestAt ?? null }
}

/** The 404 for an id that names nothing, and for the viewer's own. */
export const noSuchBusinessApplication = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no application with this id.',
  })

/** One application with its user, or 404 when this viewer may not see it. */
export async function businessApplicationFor(
  db: Executor,
  id: string,
  viewerId: string
): Promise<BusinessApplicationWithUser> {
  const [row] = await db
    .select({ application: kybApplications, userId: customers.userId })
    .from(kybApplications)
    .innerJoin(customers, eq(customers.id, kybApplications.customerId))
    .where(and(eq(kybApplications.id, id), ne(customers.userId, viewerId)))
  if (!row) throw noSuchBusinessApplication()
  return row
}

export type KybDecision =
  | { decision: 'approve'; reason?: KybApproveReason }
  | { decision: 'request_changes'; reason: KybChangeRequest }
  | { decision: 'reject'; reason: KybRejectReason }

export interface KybDecideInput {
  applicationId: string
  decision: KybDecision
  /** The version the reviewer was looking at. */
  expectedVersion: number
  reviewerId: string
  /** In demo mode, the journey of the reviewer's browser. */
  journey?: JourneyCaller | null
  audit: (entry: RouteAuditEntry) => Promise<unknown>
  /** Writes an audit row that survives the rollback of a refusal. */
  auditNow: (entry: RouteAuditEntry) => Promise<unknown>
  requestId: string
  now: Date
}

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(
  answer: Exclude<KybActionAnswer, { allowed: true }>
): ApiProblem {
  switch (answer.reason) {
    case 'KYB_APPLICATION_NOT_IN_REVIEW':
    case 'KYB_CHECK_FAILED':
      return new ApiProblem({
        status: 409,
        code: answer.reason,
        detail: answer.message,
      })
    case 'KYB_DECIDE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'KYB_OWN_APPLICATION':
      return noSuchBusinessApplication()
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

/**
 * A reviewer approves an application, asks for a change or rejects it.
 * The checks, in the order the identity reviews make them:
 *
 * 1. The customer and then the application are locked, in the order the
 *    applicant's own writes take them, so the two never wait for each
 *    other. The reviewer's own application is 404, before anything else
 *    is said about it, and an audit row keeps who tried.
 * 2. The reviewer saw the version the row has now (409 STALE_RECORD).
 * 3. The gate (kybActionGate), with the reviewer's roles read again
 *    under the lock. While any check failed there is no approval.
 * 4. An approval with something referred or flagged says why (422).
 *
 * Only an approval verifies the customer, in the same transaction. After
 * anything else the business still cannot move money.
 */
export async function decideBusinessApplication(
  tx: Tx,
  input: KybDecideInput
): Promise<BusinessApplication> {
  const { decision, reviewerId, now } = input
  const [owner] = await tx
    .select({ id: customers.id, userId: customers.userId })
    .from(customers)
    .innerJoin(kybApplications, eq(kybApplications.customerId, customers.id))
    .where(eq(kybApplications.id, input.applicationId))
    .for('update', { of: customers })
  const application =
    owner &&
    (await businessApplicationById(tx, input.applicationId, { lock: true }))
  if (!application) throw noSuchBusinessApplication()

  if (isOwnRecord(reviewerId, owner.userId)) {
    await input.auditNow({
      action: 'business.application.decision_refused',
      entity: { type: 'kyb_application', id: application.id },
      severity: 'high',
      after: { reason: BUSINESS_ERROR_CODES.own_application },
    })
    throw refusalOf({
      allowed: false,
      reason: 'KYB_OWN_APPLICATION',
      message: kybGateMessage('KYB_OWN_APPLICATION', application.state),
    })
  }

  assertFresh(application.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, reviewerId)
  const { outcomes, needsReason } = await findingsOf(tx, application)
  const answer = kybActionGate({
    application,
    outcomes,
    permissions,
    actorId: reviewerId,
    applicantUserId: owner.userId,
    journey: await journeyCheckOf(tx, input.journey, {
      type: 'kyb_application',
      id: application.id,
    }),
  })[decision.decision]
  if (!answer.allowed) throw refusalOf(answer)
  if (decision.decision === 'approve' && !decision.reason && needsReason) {
    throw new ApiProblem({
      status: 422,
      code: BUSINESS_ERROR_CODES.reason_required,
      detail:
        'Something was referred or flagged. Say why the application is approved all the same.',
      errors: [{ path: 'reason', message: 'Choose a reason.' }],
    })
  }

  const actor = { type: 'operator', id: reviewerId } as const
  const reason = decision.reason ?? null
  const move = { reason, actor, requestId: input.requestId }
  let decided: BusinessApplication
  switch (decision.decision) {
    case 'approve':
      decided = await moveBusinessApplication(tx, application, {
        ...move,
        to: 'approved',
        changes: { decisionReason: reason, decidedAt: now },
      })
      await verifyCustomer(tx, {
        customerId: application.customerId,
        actor,
        at: now,
        requestId: input.requestId,
      })
      break
    case 'request_changes':
      decided = await moveBusinessApplication(tx, application, {
        ...move,
        to: 'needs_info',
        changes: {
          requestedChange: decision.reason,
          nextAttemptAt: new Date(now.getTime() + UNTOUCHED_DEADLINE_MS),
        },
      })
      break
    case 'reject':
      decided = await moveBusinessApplication(tx, application, {
        ...move,
        to: 'rejected',
        changes: {
          decisionReason: reason,
          retryAllowed: KYB_REJECT_REASONS[decision.reason].retryAllowed,
          decidedAt: now,
        },
      })
      break
  }

  await input.audit({
    action: 'business.application.decided',
    entity: { type: 'kyb_application', id: application.id },
    severity: 'high',
    before: { state: application.state, version: application.version },
    after: {
      state: decided.state,
      reason,
      retryAllowed: decided.retryAllowed,
    },
  })
  return decided
}
