import 'server-only'

import type { Permission } from '~domain/authz/permissions'
import type { DraftAnswers, InfoRequest } from '~domain/onboarding/answers'
import {
  APPLICATION_AGGREGATE,
  customerDeclineReason,
  type ApplicationState,
  type CustomerDeclineReason,
} from '~domain/onboarding/application'
import { kycActionGate, type KycActionGate } from '~domain/onboarding/ops-gate'
import {
  describeApplicationMove,
  onboardingStatusOf,
  type OnboardingStatus,
} from '~domain/onboarding/status'
import type { TimelineEntry } from '~domain/shared/timeline'
import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import type { Customer } from '~server/customers/customers'
import type { Db, Executor } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { auditTrail, type AuditTrail } from '~server/ops/audit-trail'
import {
  timelineOf,
  toTimeline,
  type StateTransition,
} from '~server/transitions'

import {
  answersOf,
  latestApplicationOf,
  type Application,
} from './applications'
import { providerReasonOf } from './provider-reason'
import type { ApplicationWithUser } from './review'

/** The customer's latest application, as they are shown it. */
export interface CustomerApplicationView {
  id: string
  state: ApplicationState
  /** Null for a question a draft has not answered yet. */
  answers: DraftAnswers
  /** What a check asked for, while the application waits for it. */
  requestedInfo: InfoRequest | null
  /** Where to finish the provider's check, while it waits for the person. */
  checkUrl: string | null
  /** Why it was declined, when that is something the person may be told. */
  declineReason: CustomerDeclineReason | null
  submittedAt: string | null
  decidedAt: string | null
  createdAt: string
  updatedAt: string
}

/** Where a person stands with onboarding. GET /api/v1/onboarding. */
export interface OnboardingView {
  status: OnboardingStatus
  application: CustomerApplicationView | null
  timeline: TimelineEntry[]
}

const iso = (at: Date | null) => (at ? at.toISOString() : null)

function customerApplicationView(
  application: Application
): CustomerApplicationView {
  return {
    id: application.id,
    state: application.state,
    answers: answersOf(application),
    requestedInfo: application.requestedInfo,
    checkUrl:
      application.state === 'hosted_check' ? application.checkUrl : null,
    declineReason:
      application.state === 'rejected'
        ? customerDeclineReason(application.outcomeReason)
        : null,
    submittedAt: iso(application.submittedAt),
    decidedAt: iso(application.decidedAt),
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
  }
}

/**
 * The customer's timeline of one application. Only the words of
 * describeApplicationMove reach it: no reason code, no reviewer and no
 * provider reference.
 */
export function customerTimeline(
  transitions: readonly StateTransition[],
  application: Pick<Application, 'retryAllowed'>
): TimelineEntry[] {
  const last = transitions.at(-1)?.id
  return toTimeline(transitions, (transition) =>
    describeApplicationMove(
      transition.toState,
      transition.id === last,
      application
    )
  )
}

/** Only the status the person is shown, as the overview card needs it. */
export async function onboardingStatusOfCustomer(
  db: Executor,
  customer: Customer
): Promise<OnboardingStatus> {
  const latest = await latestApplicationOf(db, customer.id)
  return onboardingStatusOf({
    customer,
    application: latest
      ? { state: latest.state, retryAllowed: latest.retryAllowed }
      : null,
  })
}

/**
 * Everything the onboarding page needs: the status the person is
 * shown, their latest application and its timeline.
 *
 * Read at one moment (readSnapshot), so a move that commits between the
 * read of the application and the read of its moves cannot give a card
 * that contradicts its own timeline.
 */
export function onboardingViewOf(
  db: Db,
  customer: Customer
): Promise<OnboardingView> {
  return readSnapshot(db, (tx) => onboardingViewIn(tx, customer))
}

/**
 * The same, inside a transaction the caller holds. For a write route,
 * whose transaction has the application locked, so nothing moves it
 * between the two reads.
 */
export async function onboardingViewIn(
  db: Executor,
  customer: Customer
): Promise<OnboardingView> {
  const latest = await latestApplicationOf(db, customer.id)
  const status = onboardingStatusOf({
    customer,
    application: latest
      ? { state: latest.state, retryAllowed: latest.retryAllowed }
      : null,
  })
  if (!latest) return { status, application: null, timeline: [] }
  return {
    status,
    application: customerApplicationView(latest),
    timeline: customerTimeline(
      await timelineOf(db, APPLICATION_AGGREGATE, latest.id),
      latest
    ),
  }
}

/** One move of an application, as staff see it. */
export interface StaffTimelineEntry {
  id: string
  from: string | null
  to: string
  reason: string | null
  /**
   * What the provider said, when its words were not a code the
   * product knows (reasonFromProvider). For staff only: no customer
   * route carries it.
   */
  providerReason: string | null
  actor: { type: string; id: string | null; name: string | null }
  at: string
}

/** The person who applied, as they signed in. */
export interface ApplicantView {
  name: string | null
  email: string | null
}

/** An application as staff see it: everything, including the reasons. */
export interface StaffApplicationView {
  id: string
  customerId: string
  userId: string
  applicant: ApplicantView
  state: ApplicationState
  version: number
  answers: DraftAnswers
  requestedInfo: InfoRequest | null
  outcomeReason: string | null
  retryAllowed: boolean
  providerReference: string | null
  submissions: number
  submittedAt: string | null
  decidedAt: string | null
  createdAt: string
  updatedAt: string
}

/** One application, its moves, and what the viewer may do with it. */
export interface StaffApplicationDetail {
  application: StaffApplicationView
  timeline: StaffTimelineEntry[]
  actions: KycActionGate
  /** Null for a viewer whose roles do not read the audit log. */
  auditTrail: AuditTrail | null
}

/** The person asking, as the gate needs them. */
export interface StaffViewer {
  id: string
  permissions: readonly Permission[]
}

/** The users with these ids, by id. One the provider no longer has is null. */
async function usersOf(
  db: Executor,
  auth: AuthAdapter,
  ids: readonly string[]
): Promise<Map<string, AuthUser | null>> {
  // One call for every person, never one per id: a page of 100 would
  // be 100 queries on one connection, or 100 requests to a provider
  const users = await auth.users.findMany(db, ids)
  const byId = new Map(users.map((user) => [user.id, user]))
  return new Map(ids.map((id) => [id, byId.get(id) ?? null]))
}

export function staffApplicationView(
  { application, userId }: ApplicationWithUser,
  user: AuthUser | null
): StaffApplicationView {
  return {
    id: application.id,
    customerId: application.customerId,
    userId,
    applicant: { name: user?.name ?? null, email: user?.email ?? null },
    state: application.state,
    version: application.version,
    answers: answersOf(application),
    requestedInfo: application.requestedInfo,
    outcomeReason: application.outcomeReason,
    retryAllowed: application.retryAllowed,
    providerReference: application.providerReference,
    submissions: application.submissions,
    submittedAt: iso(application.submittedAt),
    decidedAt: iso(application.decidedAt),
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
  }
}

/** Applications as a list shows them, each with the name of who applied. */
export async function staffApplicationViews(
  db: Executor,
  auth: AuthAdapter,
  rows: readonly ApplicationWithUser[]
): Promise<StaffApplicationView[]> {
  const users = await usersOf(
    db,
    auth,
    rows.map((row) => row.userId)
  )
  return rows.map((row) =>
    staffApplicationView(row, users.get(row.userId) ?? null)
  )
}

/** Every move of an application, for staff: states, reasons and who. */
export function staffTimeline(
  transitions: readonly StateTransition[],
  names: ReadonlyMap<string, AuthUser | null> = new Map()
): StaffTimelineEntry[] {
  return transitions.map((transition) => ({
    id: String(transition.id),
    from: transition.fromState,
    to: transition.toState,
    reason: transition.reason,
    providerReason: providerReasonOf(transition.detail),
    actor: {
      type: transition.actorType,
      id: transition.actorId,
      name: transition.actorId
        ? (names.get(transition.actorId)?.name ?? null)
        : null,
    },
    at: transition.createdAt.toISOString(),
  }))
}

/**
 * Everything the detail screen shows of an application: the
 * application with who applied, every move with who made it, for
 * approve and reject whether this viewer may take them now, and the
 * audit trail for a viewer whose roles read the audit log.
 *
 * It reads the moves after the application. Pass a transaction that
 * sees one moment: readSnapshot for a read, or the transaction of a
 * decision that holds the row's lock.
 */
export async function staffApplicationDetail(
  db: Executor,
  input: { found: ApplicationWithUser; auth: AuthAdapter; viewer: StaffViewer }
): Promise<StaffApplicationDetail> {
  const { found, auth, viewer } = input
  const transitions = await timelineOf(
    db,
    APPLICATION_AGGREGATE,
    found.application.id
  )
  const users = await usersOf(db, auth, [
    found.userId,
    ...transitions.flatMap((move) => (move.actorId ? [move.actorId] : [])),
  ])
  return {
    application: staffApplicationView(found, users.get(found.userId) ?? null),
    timeline: staffTimeline(transitions, users),
    actions: kycActionGate({
      application: found.application,
      permissions: viewer.permissions,
      actorId: viewer.id,
      applicantUserId: found.userId,
    }),
    auditTrail: await auditTrail(db, {
      targetType: 'kyc_application',
      targetId: found.application.id,
      permissions: viewer.permissions,
      auth,
    }),
  }
}
