import 'server-only'

import { and, asc, count, desc, eq, min, ne, sql, type SQL } from 'drizzle-orm'

import {
  DECLINE_REASONS,
  type ApplicationState,
  type DeclineReason,
} from '~domain/onboarding/application'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import {
  kycActionGate,
  kycGateMessage,
  type KycActionAnswer,
} from '~domain/onboarding/ops-gate'
import { isOwnRecord } from '~domain/ops/gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import { accessOf } from '~server/authz/roles'
import { verifyCustomer } from '~server/customers/changes'
import type { Executor, Tx } from '~server/db/client'
import { customers, kycApplications } from '~server/db/schema'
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
  applicationById,
  moveApplication,
  type Application,
} from './applications'

/** Applications per page, when the request does not say. */
export const KYC_PAGE_SIZE = 100

/** An application with the user it belongs to, for staff. */
export interface ApplicationWithUser {
  application: Application
  userId: string
}

/** What a list of applications shows: one state, or every application. */
export type ApplicationListFilter = ApplicationState | 'all'

/** Where a page ends: the sort time and id of its last application. */
export interface ApplicationCursor {
  at: Date
  id: string
}

/** The cursor of a page that ended on this application. */
export function encodeApplicationCursor(
  filter: ApplicationListFilter,
  cursor: ApplicationCursor
): string {
  return encodeCursor(cursor, `kyc:${filter}`)
}

/** The cursor, or null for one this server did not write for this list. */
export function decodeApplicationCursor(
  text: string,
  filter: ApplicationListFilter
): ApplicationCursor | null {
  return decodeCursor(text, `kyc:${filter}`)
}

export interface ApplicationPage {
  applications: ApplicationWithUser[]
  nextCursor: string | null
}

/**
 * One page of the applications this viewer may see.
 *
 * - In review, the default, is the queue: the longest waiting first.
 *   Nothing else moves an application in review, so the time of its
 *   last change is when it got there.
 * - Any other state, and `all`, come newest application first.
 *
 * `id` narrows the list to one application. The viewer's own
 * application is never in it, whatever their role: the person an
 * application is about never sees it in ops. See compliance/ops.ts,
 * which does the same for holds.
 *
 * The cursor is the sort time and the id of the last application of
 * the page. The columns keep microseconds and a cursor keeps
 * milliseconds, so the list sorts and compares on the time cut to the
 * millisecond, and the cursor names its row exactly.
 */
export async function listApplications(
  db: Executor,
  input: {
    filter: ApplicationListFilter
    id: string | null
    cursor: ApplicationCursor | null
    limit: number
    /** The user asking. */
    viewerId: string
  }
): Promise<ApplicationPage> {
  const { filter, cursor, limit } = input
  const t = kycApplications
  const queue = filter === 'in_review'
  const column = queue ? t.updatedAt : t.createdAt
  const sortAt = sql`date_trunc('milliseconds', ${column})`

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
    .select({ application: t, userId: customers.userId })
    .from(t)
    .innerJoin(customers, eq(customers.id, t.customerId))
    .where(and(...conditions))
    .orderBy(
      ...(queue
        ? [sql`${sortAt} asc`, asc(t.id)]
        : [sql`${sortAt} desc`, desc(t.id)])
    )
    .limit(limit + 1)

  const applications = rows.slice(0, limit)
  const last = applications.at(-1)?.application
  return {
    applications,
    nextCursor:
      rows.length > limit && last
        ? encodeApplicationCursor(filter, {
            at: queue ? last.updatedAt : last.createdAt,
            id: last.id,
          })
        : null,
  }
}

/** How many applications wait for a reviewer, and since when the oldest. */
export interface ReviewQueueCount {
  waiting: number
  oldestAt: Date | null
}

/**
 * The applications in review this viewer may see, counted as the queue
 * lists them: their own is left out. For the console's home.
 */
export async function countReviewQueue(
  db: Executor,
  viewerId: string
): Promise<ReviewQueueCount> {
  const [row] = await db
    .select({
      waiting: count(),
      oldestAt: min(kycApplications.updatedAt),
    })
    .from(kycApplications)
    .innerJoin(customers, eq(customers.id, kycApplications.customerId))
    .where(
      and(
        eq(kycApplications.state, 'in_review'),
        ne(customers.userId, viewerId)
      )
    )
  return { waiting: row.waiting, oldestAt: row.oldestAt ?? null }
}

/**
 * One application with its user, or null when there is none this viewer
 * may see. An application of the viewer's own customer record is one
 * that does not exist, to them.
 */
export async function applicationWithUser(
  db: Executor,
  id: string,
  viewerId: string
): Promise<ApplicationWithUser | null> {
  const [row] = await db
    .select({ application: kycApplications, userId: customers.userId })
    .from(kycApplications)
    .innerJoin(customers, eq(customers.id, kycApplications.customerId))
    .where(and(eq(kycApplications.id, id), ne(customers.userId, viewerId)))
  return row ?? null
}

export type Decision =
  { decision: 'approve' } | { decision: 'reject'; reason: DeclineReason }

export interface DecideInput {
  applicationId: string
  decision: Decision
  /** The version the reviewer was looking at. */
  expectedVersion: number
  /** The member of staff who decides. */
  reviewerId: string
  /** In demo mode, the journey of the reviewer's browser. */
  journey?: JourneyCaller | null
  audit: (entry: RouteAuditEntry) => Promise<unknown>
  /**
   * Writes an audit row outside the transaction, for a refusal: the row
   * has to survive the rollback the refusal causes.
   */
  auditNow: (entry: RouteAuditEntry) => Promise<unknown>
  requestId: string
  now: Date
}

const notFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no application with this id.',
  })

/**
 * The refusal the API sends for an action the gate does not allow. A
 * refusal for the reviewer's own application is 404, as for an id that
 * does not exist, with the code kept in an audit row only.
 */
async function refusalOf(
  answer: Exclude<KycActionAnswer, { allowed: true }>,
  input: DecideInput,
  applicationId: string
): Promise<ApiProblem> {
  switch (answer.reason) {
    case 'KYC_APPLICATION_NOT_IN_REVIEW':
      return new ApiProblem({
        status: 409,
        code: ONBOARDING_ERROR_CODES.not_in_review,
        detail: 'This application is not waiting for a reviewer.',
      })
    case 'KYC_DECIDE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'KYC_OWN_APPLICATION':
      // Staff may look at the audit row to see who tried
      await input.auditNow({
        action: 'onboarding.application.decision_refused',
        entity: { type: 'kyc_application', id: applicationId },
        severity: 'high',
        after: { reason: ONBOARDING_ERROR_CODES.own_application },
      })
      return notFound()
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

/**
 * A reviewer approves or rejects an application the provider passed to
 * staff. The checks, in order:
 *
 * 1. The application is locked, so two reviewers deciding at once
 *    decide one after the other. An application of the reviewer's own
 *    customer record is then 404, as for an id that does not exist and
 *    as reading it answers, before anything else is said about it. The
 *    code KYC_OWN_APPLICATION goes in an audit row, never in the answer.
 * 2. The reviewer saw the version the row has now (409 STALE_RECORD).
 * 3. The gate (kycActionGate), with the reviewer's roles read again:
 *    the permission was checked before the transaction began, and a
 *    role taken away while the request waited for the lock is seen
 *    here (403 FORBIDDEN). An application that does not wait for a
 *    reviewer is 409, with a code of its own.
 *
 * An approval verifies the customer in the same transaction, so what
 * they may do changes with the decision.
 */
export async function decideApplication(
  tx: Tx,
  input: DecideInput
): Promise<ApplicationWithUser> {
  const application = await applicationById(tx, input.applicationId, {
    lock: true,
  })
  if (!application) throw notFound()
  const [owner] = await tx
    .select({ userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, application.customerId))
  if (!owner) throw notFound()

  // First of all: the reviewer's own application does not exist to
  // them, whatever its state or version. The gate's last rule says the
  // same, and this says it before anything else can
  if (isOwnRecord(input.reviewerId, owner.userId)) {
    throw await refusalOf(
      {
        allowed: false,
        reason: 'KYC_OWN_APPLICATION',
        message: kycGateMessage('KYC_OWN_APPLICATION', application.state),
      },
      input,
      application.id
    )
  }

  assertFresh(application.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, input.reviewerId)
  const answer = kycActionGate({
    application,
    permissions,
    actorId: input.reviewerId,
    applicantUserId: owner.userId,
    journey: await journeyCheckOf(tx, input.journey, {
      type: 'kyc_application',
      id: application.id,
    }),
  })[input.decision.decision]
  if (!answer.allowed) throw await refusalOf(answer, input, application.id)

  const reviewer = { type: 'operator', id: input.reviewerId } as const
  const { decision } = input
  let decided: Application
  if (decision.decision === 'approve') {
    decided = await moveApplication(tx, application, {
      to: 'approved',
      changes: { outcomeReason: null, decidedAt: input.now },
      actor: reviewer,
      requestId: input.requestId,
    })
    await verifyCustomer(tx, {
      customerId: application.customerId,
      actor: reviewer,
      at: input.now,
      requestId: input.requestId,
    })
  } else {
    decided = await moveApplication(tx, application, {
      to: 'rejected',
      changes: {
        outcomeReason: decision.reason,
        retryAllowed: DECLINE_REASONS[decision.reason].retryAllowed,
        decidedAt: input.now,
      },
      reason: decision.reason,
      actor: reviewer,
      requestId: input.requestId,
    })
  }

  await input.audit({
    action: 'onboarding.application.decided',
    entity: { type: 'kyc_application', id: application.id },
    severity: 'high',
    before: { state: application.state, version: application.version },
    after: {
      state: decided.state,
      reason: decided.outcomeReason,
      retryAllowed: decided.retryAllowed,
    },
  })
  return { application: decided, userId: owner.userId }
}
