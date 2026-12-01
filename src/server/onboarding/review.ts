import 'server-only'

import { and, asc, eq, ne } from 'drizzle-orm'

import {
  DECLINE_REASONS,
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
import type { RouteAuditEntry } from '~server/http/define-route'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'

import {
  applicationById,
  moveApplication,
  type Application,
} from './applications'

/** How many applications the queue shows at most. */
export const REVIEW_QUEUE_LIMIT = 100

/** An application with the user it belongs to, for staff. */
export interface ApplicationWithUser {
  application: Application
  userId: string
}

/**
 * The applications waiting for a reviewer, the longest waiting first.
 * Nothing else moves an application in review, so the time of its last
 * change is when it got there.
 *
 * Without the viewer's own application, whatever their role: the person
 * an application is about never sees it in ops. See compliance/ops.ts,
 * which does the same for holds.
 */
export async function reviewQueue(
  db: Executor,
  viewerId: string
): Promise<ApplicationWithUser[]> {
  const rows = await db
    .select({ application: kycApplications, userId: customers.userId })
    .from(kycApplications)
    .innerJoin(customers, eq(customers.id, kycApplications.customerId))
    .where(
      and(
        eq(kycApplications.state, 'in_review'),
        ne(customers.userId, viewerId)
      )
    )
    .orderBy(asc(kycApplications.updatedAt))
    .limit(REVIEW_QUEUE_LIMIT)
  return rows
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
