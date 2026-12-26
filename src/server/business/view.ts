import 'server-only'

import { and, asc, eq, inArray, not, or } from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import {
  BUSINESS_APPLICATION_AGGREGATE,
  customerKybRejectReason,
  expiryReasonOf,
  isEditableBusinessApplication,
} from '~domain/business/application'
import { approvalNeedsReason, kybActionGate } from '~domain/business/ops-gate'
import {
  isBeneficialOwner,
  partyChanges,
  replacedCompanies,
  reviewFlags,
  type CheckedParty,
} from '~domain/business/parties'
import { sandboxCompanyIdOf, sandboxPersonIdOf } from '~domain/business/sandbox'
import { businessStatusOf, describeBusinessMove } from '~domain/business/status'
import type { OnboardingStatus } from '~domain/onboarding/status'
import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import type { Customer } from '~server/customers/customers'
import type { Db, Executor } from '~server/db/client'
import {
  kybApplications,
  kybParties,
  kybSendings,
  kycApplications,
} from '~server/db/schema'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCheckOf, type JourneyCaller } from '~server/demo/journeys'
import { serverEnv } from '~server/env'
import type {
  businessSchema,
  kybApplicationDetailSchema,
  kybApplicationSummarySchema,
} from '~server/http/contracts/business'
import { auditTrail } from '~server/ops/audit-trail'
import { usersById } from '~server/ops/people'
import { timelineOf } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import {
  latestBusinessApplicationOf,
  partiesOf,
  sendingOf,
  type BusinessApplication,
  type BusinessParty,
  type BusinessSending,
} from './applications'

export type BusinessView = z.input<typeof businessSchema>
export type KybApplicationDetail = z.input<typeof kybApplicationDetailSchema>
export type KybApplicationSummary = z.input<typeof kybApplicationSummarySchema>

const iso = (at: Date | null) => at?.toISOString() ?? null

/** The company of a sending, or null before one was chosen or after a purge. */
function companyOf(sending: BusinessSending | null) {
  if (!sending) return null
  const {
    legalName,
    legalForm,
    registrationNumber,
    country,
    registeredAddress,
    activity,
  } = sending
  return legalName &&
    legalForm &&
    registrationNumber &&
    country &&
    registeredAddress &&
    activity
    ? {
        legalName,
        legalForm,
        registrationNumber,
        country,
        registeredAddress,
        activity,
      }
    : null
}

/** What both sides read of a person. What the check found is not in it. */
const personOf = (party: BusinessParty) => ({
  name: party.name,
  country: party.country,
  shareBps: party.shareBps,
  control: party.control,
  isDirector: party.isDirector,
  isSeniorManager: party.isSeniorManager,
  isApplicant: party.isApplicant,
  authority: party.authority,
  politicallyExposed: party.politicallyExposed,
  throughCompany: party.throughCompany,
})

/**
 * The sending the applicant reads: what they saved last while the next
 * step is theirs, and otherwise what they sent. An application that was
 * never sent has only its draft.
 */
async function sendingForApplicant(
  db: Executor,
  { id, state, submissions }: BusinessApplication
): Promise<BusinessSending | null> {
  const draft =
    submissions === 0 || isEditableBusinessApplication(state)
      ? await sendingOf(db, id, submissions + 1)
      : null
  return draft ?? sendingOf(db, id, submissions)
}

/** Only the status, as the overview card needs it. */
export async function businessStatusOfCustomer(
  db: Executor,
  customer: Customer
): Promise<OnboardingStatus> {
  return businessStatusOf({
    customer,
    application: await latestBusinessApplicationOf(db, customer.id),
  })
}

/** Whether this customer may apply as a business: see becomeBusiness. */
async function mayBeBusiness(
  db: Executor,
  customer: Customer
): Promise<boolean> {
  if (customer.kind === 'business') return true
  if (customer.verifiedAt !== null) return false
  const [application] = await db
    .select({ id: kycApplications.id })
    .from(kycApplications)
    .where(eq(kycApplications.customerId, customer.id))
    .limit(1)
  return application === undefined
}

/**
 * Everything the business page needs, read at one moment: where the
 * application stands, what it holds and its timeline. Never what a
 * check found, or about whom.
 */
export function businessViewOf(
  db: Db,
  customer: Customer
): Promise<BusinessView> {
  return readSnapshot(db, async (tx) => {
    const latest = await latestBusinessApplicationOf(tx, customer.id)
    const open = await mayBeBusiness(tx, customer)
    const base = {
      open,
      status: open
        ? businessStatusOf({ customer, application: latest })
        : ('not_started' as const),
      ownerThresholdBps: serverEnv().BENEFICIAL_OWNER_THRESHOLD_BPS,
    }
    if (!latest) return { ...base, application: null, timeline: [] }

    const transitions = await timelineOf(
      tx,
      BUSINESS_APPLICATION_AGGREGATE,
      latest.id
    )
    const sending = await sendingForApplicant(tx, latest)
    const people = sending
      ? await partiesOf(tx, latest.id, sending.submission)
      : []
    const company = companyOf(sending)
    return {
      ...base,
      application: {
        id: latest.id,
        state: latest.state,
        company: company && {
          ...company,
          pick: sandboxCompanyIdOf(company.registrationNumber),
        },
        people: people.map((party) => ({
          ...personOf(party),
          pick: party.isApplicant ? null : sandboxPersonIdOf(party.name),
        })),
        noOwnerReason: sending?.noOwnerReason ?? null,
        requestedChange:
          latest.state === 'needs_info' ? latest.requestedChange : null,
        declineReason:
          latest.state === 'rejected'
            ? customerKybRejectReason(latest.decisionReason)
            : null,
        expiryReason:
          latest.state === 'expired'
            ? expiryReasonOf(latest.decisionReason)
            : null,
        submittedAt: iso(latest.submittedAt),
        decidedAt: iso(latest.decidedAt),
      },
      timeline: toTimeline(transitions, (transition) =>
        describeBusinessMove(
          transition.toState,
          transition.id === transitions.at(-1)?.id,
          latest
        )
      ),
    }
  })
}

/** An application with the user it belongs to, for staff. */
export interface BusinessApplicationWithUser {
  application: BusinessApplication
  userId: string
}

/** What staff read of who applied. */
const applicantOf = (user: AuthUser | null | undefined) => ({
  name: user?.name ?? null,
  email: user?.email ?? null,
})

const summaryOf = (
  application: BusinessApplication,
  /** The last sending. Staff are never shown a draft of the next one. */
  sending: BusinessSending | null,
  user: AuthUser | null | undefined
): KybApplicationSummary => ({
  id: application.id,
  customerId: application.customerId,
  applicant: applicantOf(user),
  legalName: sending?.legalName ?? null,
  country: sending?.country ?? null,
  state: application.state,
  version: application.version,
  createdAt: application.createdAt.toISOString(),
  updatedAt: application.updatedAt.toISOString(),
})

/** The rows of a list, each with who applied. */
export async function kybApplicationSummaries(
  db: Executor,
  auth: AuthAdapter,
  rows: readonly (BusinessApplicationWithUser & {
    sending: BusinessSending | null
  })[]
): Promise<KybApplicationSummary[]> {
  const users = await usersById(
    db,
    auth,
    rows.map(({ userId }) => userId)
  )
  return rows.map(({ application, sending, userId }) =>
    summaryOf(application, sending, users.get(userId))
  )
}

/**
 * What a reviewer has to weigh: the company and the people as last sent,
 * every company and person an earlier sending of the customer named
 * whose check was not clear, and what follows from both. The decision
 * and the screen read it, so an approval asks for a reason exactly when
 * the screen says so.
 */
export async function findingsOf(
  db: Executor,
  application: BusinessApplication
) {
  const { id, customerId, submissions } = application
  const sending = await sendingOf(db, id, submissions)
  const parties = await partiesOf(db, id, submissions)
  const people: CheckedParty[] = await db
    .select({
      name: kybParties.name,
      country: kybParties.country,
      isApplicant: kybParties.isApplicant,
      outcome: kybParties.outcome,
    })
    .from(kybParties)
    .innerJoin(
      kybApplications,
      eq(kybApplications.id, kybParties.applicationId)
    )
    .where(
      and(
        eq(kybApplications.customerId, customerId),
        inArray(kybParties.outcome, ['refer', 'failed']),
        or(
          not(eq(kybParties.applicationId, id)),
          not(eq(kybParties.submission, submissions))
        )
      )
    )
  const companies = await db
    .select({
      legalName: kybSendings.legalName,
      registrationNumber: kybSendings.registrationNumber,
      outcome: kybSendings.companyOutcome,
      reason: kybSendings.companyReason,
    })
    .from(kybSendings)
    .innerJoin(
      kybApplications,
      eq(kybApplications.id, kybSendings.applicationId)
    )
    .where(
      and(
        eq(kybApplications.customerId, customerId),
        inArray(kybSendings.companyOutcome, ['refer', 'failed'])
      )
    )
    .orderBy(asc(kybApplications.createdAt), asc(kybSendings.submission))

  // Nothing to weigh before a sending, or once it is purged
  const thresholdBps = sending?.thresholdBps ?? null
  const replaced = sending
    ? replacedCompanies(companies, sending.registrationNumber)
    : []
  const flags =
    thresholdBps === null
      ? []
      : reviewFlags({
          parties,
          thresholdBps,
          earlier: people,
          companyReplaced: replaced.length > 0,
        })
  const outcomes = [
    sending?.companyOutcome ?? null,
    ...parties.map((party) => party.outcome),
  ]
  return {
    sending,
    parties,
    replaced,
    flags,
    outcomes,
    needsReason: approvalNeedsReason({ outcomes, flags }),
  }
}

/** The person asking, as the gate needs them. */
export interface KybViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

/**
 * Everything the detail screen shows of an application. Pass a
 * transaction that sees one moment (readSnapshot).
 */
export async function kybApplicationDetail(
  db: Executor,
  input: {
    found: BusinessApplicationWithUser
    auth: AuthAdapter
    viewer: KybViewer
  }
): Promise<KybApplicationDetail> {
  const { found, auth, viewer } = input
  const { application, userId } = found
  const { sending, parties, replaced, flags, outcomes, needsReason } =
    await findingsOf(db, application)
  const before =
    sending && sending.submission > 1
      ? {
          sending: await sendingOf(db, application.id, sending.submission - 1),
          parties: await partiesOf(db, application.id, sending.submission - 1),
        }
      : null
  const transitions = await timelineOf(
    db,
    BUSINESS_APPLICATION_AGGREGATE,
    application.id
  )
  const users = await usersById(db, auth, [
    userId,
    ...transitions.map((move) => move.actorId),
  ])
  const thresholdBps = sending?.thresholdBps ?? null

  return {
    application: {
      ...summaryOf(application, sending, users.get(userId)),
      userId,
      company: companyOf(sending),
      companyFinding: sending?.companyOutcome
        ? { outcome: sending.companyOutcome, reason: sending.companyReason }
        : null,
      people: parties.map((party) => ({
        id: party.id,
        ...personOf(party),
        isOwner:
          thresholdBps !== null && isBeneficialOwner(party, thresholdBps),
        finding: party.outcome && {
          outcome: party.outcome,
          reason: party.reason,
        },
      })),
      thresholdBps,
      noOwnerReason: sending?.noOwnerReason ?? null,
      requestedChange: application.requestedChange,
      decisionReason: application.decisionReason,
      retryAllowed: application.retryAllowed,
      providerReference: application.providerReference,
      submissions: application.submissions,
      submittedAt: iso(application.submittedAt),
      decidedAt: iso(application.decidedAt),
      purgedAt: iso(application.purgedAt),
    },
    flags,
    replacedCompanies: replaced.flatMap(({ legalName, outcome, reason }) =>
      legalName && outcome ? [{ legalName, finding: { outcome, reason } }] : []
    ),
    changes: before && {
      company:
        before.sending?.registrationNumber !== sending?.registrationNumber,
      people: partyChanges(before.parties, parties),
    },
    approvalNeedsReason: needsReason,
    timeline: transitions.map((move) => ({
      id: String(move.id),
      from: move.fromState,
      to: move.toState,
      reason: move.reason,
      actor: {
        type: move.actorType,
        id: move.actorId,
        name: move.actorId ? (users.get(move.actorId)?.name ?? null) : null,
      },
      at: move.createdAt.toISOString(),
    })),
    actions: kybActionGate({
      application,
      outcomes,
      permissions: viewer.permissions,
      actorId: viewer.id,
      applicantUserId: userId,
      journey: await journeyCheckOf(db, viewer.journey, {
        type: 'kyb_application',
        id: application.id,
      }),
    }),
    auditTrail: await auditTrail(db, {
      targetType: 'kyb_application',
      targetId: application.id,
      permissions: viewer.permissions,
      auth,
    }),
  }
}
