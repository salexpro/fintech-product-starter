import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import {
  BUSINESS_APPLICATION_AGGREGATE,
  isEditableBusinessApplication,
  mayStartBusinessApplication,
  UNTOUCHED_DEADLINE_MS,
} from '~domain/business/application'
import {
  businessDetailsSchema,
  type BusinessDetailsInput,
  type BusinessDraftInput,
} from '~domain/business/details'
import { BUSINESS_ERROR_CODES } from '~domain/business/errors'
import {
  isBeneficialOwner,
  ownershipProblems,
  toParties,
} from '~domain/business/parties'
import { sandboxCompany } from '~domain/business/sandbox'
import { isVerified } from '~domain/customers/customer'
import { API_ERROR_CODES } from '~lib/api/problem'
import { becomeBusiness } from '~server/customers/changes'
import type { Customer } from '~server/customers/customers'
import type { Tx } from '~server/db/client'
import { kybApplications, kybParties, kybSendings } from '~server/db/schema'
import { serverEnv } from '~server/env'
import type { RouteAuditEntry } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'

import {
  companyColumns,
  latestBusinessApplicationOf,
  lockOpenBusinessApplication,
  moveBusinessApplication,
  type BusinessActor,
  type BusinessApplication,
} from './applications'
import { BUSINESS_APPLICATION_EVENTS } from './events'

/** What the applicant's two writes need from their route. */
export interface BusinessWriteInput<
  Details extends BusinessDraftInput = BusinessDetailsInput,
> {
  customer: Customer
  details: Details
  /** The name the applicant signed in with: the one on the application. */
  applicantName: string
  /** The person, as `{ type: 'user', id }`. */
  actor: BusinessActor
  /** Writes an audit row in the route's transaction. */
  audit: (entry: RouteAuditEntry) => Promise<unknown>
  requestId: string
  now: Date
}

const refuse = (
  code: (typeof BUSINESS_ERROR_CODES)[keyof typeof BUSINESS_ERROR_CODES],
  detail: string
) => new ApiProblem({ status: 409, code, detail })

/**
 * The application the applicant can write to: the open one, or a new
 * draft when there is none and one may be started.
 *
 * becomeBusiness locks the customer row first, and a reviewer's decision
 * takes the same lock first. So the writes about one customer come one
 * after the other: of two first drafts at the same moment, the second
 * finds the draft the first one made.
 */
async function writableApplication(
  tx: Tx,
  input: BusinessWriteInput<BusinessDraftInput>
): Promise<{ application: BusinessApplication; started: boolean }> {
  const customer = await becomeBusiness(tx, {
    customerId: input.customer.id,
    actor: input.actor,
    requestId: input.requestId,
  })
  if (isVerified(customer)) {
    throw refuse(
      BUSINESS_ERROR_CODES.already_verified,
      'Your business is verified already. There is nothing to send.'
    )
  }

  const open = await lockOpenBusinessApplication(tx, customer.id)
  if (open) {
    if (!isEditableBusinessApplication(open.state)) {
      throw refuse(
        BUSINESS_ERROR_CODES.locked,
        'Your application is being checked. You cannot change it until it comes back.'
      )
    }
    return { application: open, started: false }
  }
  if (
    !mayStartBusinessApplication(
      await latestBusinessApplicationOf(tx, customer.id)
    )
  ) {
    throw refuse(
      BUSINESS_ERROR_CODES.closed,
      'Your last application was declined, and we cannot take a new one.'
    )
  }

  const [inserted] = await tx
    .insert(kybApplications)
    .values({ customerId: customer.id })
    .returning()
  await recordTransition(tx, {
    aggregateType: BUSINESS_APPLICATION_AGGREGATE,
    aggregateId: inserted.id,
    from: null,
    to: inserted.state,
    actor: input.actor,
    requestId: input.requestId,
  })
  await input.audit({
    action: 'business.application.started',
    entity: { type: 'kyb_application', id: inserted.id },
    after: { state: inserted.state },
  })
  return { application: inserted, started: true }
}

/**
 * Writes the details and the people as the sending to come, in place of
 * an earlier draft of it. The sendings before it are never touched: they
 * are what was checked and what staff read. `thresholdBps` is kept with
 * it once it is sent.
 */
async function writeDetails(
  tx: Tx,
  application: BusinessApplication,
  input: BusinessWriteInput<BusinessDraftInput>,
  sending: { thresholdBps: number; sent: boolean }
): Promise<BusinessApplication> {
  const { details } = input
  const company = details.company ? sandboxCompany(details.company) : null
  const parties = toParties(details, input.applicantName)
  const applicationId = application.id
  const submission = application.submissions + 1

  await tx
    .delete(kybParties)
    .where(
      and(
        eq(kybParties.applicationId, applicationId),
        eq(kybParties.submission, submission)
      )
    )
  await tx
    .delete(kybSendings)
    .where(
      and(
        eq(kybSendings.applicationId, applicationId),
        eq(kybSendings.submission, submission)
      )
    )
  await tx.insert(kybSendings).values({
    applicationId,
    submission,
    ...(company && companyColumns(company)),
    // Kept only while it stands for something: nobody is an owner
    noOwnerReason: parties.some((party) =>
      isBeneficialOwner(party, sending.thresholdBps)
    )
      ? null
      : (details.noOwnerReason ?? null),
    thresholdBps: sending.sent ? sending.thresholdBps : null,
  })
  if (parties.length > 0) {
    await tx
      .insert(kybParties)
      .values(parties.map((party) => ({ ...party, applicationId, submission })))
  }
  const [touched] = await tx
    .update(kybApplications)
    .set({
      nextAttemptAt: new Date(input.now.getTime() + UNTOUCHED_DEADLINE_MS),
    })
    .where(eq(kybApplications.id, applicationId))
    .returning()
  return touched
}

const thresholdNow = () => serverEnv().BENEFICIAL_OWNER_THRESHOLD_BPS

/**
 * Starts an application or changes the open one, and sends nothing. A
 * draft may leave parts out. After a reviewer asked for a change, every
 * part has to stay there.
 */
export async function saveBusinessDraft(
  tx: Tx,
  input: BusinessWriteInput<BusinessDraftInput>
): Promise<BusinessApplication> {
  const { application, started } = await writableApplication(tx, input)
  if (application.submissions > 0) {
    const whole = businessDetailsSchema.safeParse(input.details)
    if (!whole.success) {
      throw new ApiProblem({
        status: 422,
        code: API_ERROR_CODES.validation_failed,
        detail:
          'Your application was sent once, so every part needs an answer.',
        errors: whole.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }
  }
  const saved = await writeDetails(tx, application, input, {
    thresholdBps: thresholdNow(),
    sent: false,
  })
  if (!started) {
    await input.audit({
      action: 'business.application.saved',
      entity: { type: 'kyb_application', id: saved.id },
      after: { state: saved.state },
    })
  }
  return saved
}

/**
 * Sends the application for checking: holds the people to the rules of
 * ownership, saves the details and moves it to `submitted`. The event
 * appended with it opens the case with the provider, so the caller
 * kicks background work once this has returned.
 */
export async function submitBusinessApplication(
  tx: Tx,
  input: BusinessWriteInput
): Promise<BusinessApplication> {
  const { application } = await writableApplication(tx, input)
  const thresholdBps = thresholdNow()
  const parties = toParties(input.details, input.applicantName)
  const problems = ownershipProblems({
    parties,
    noOwnerReason: input.details.noOwnerReason ?? null,
    thresholdBps,
  })
  if (problems.length > 0) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: problems[0].message,
      errors: problems,
    })
  }

  const written = await writeDetails(tx, application, input, {
    thresholdBps,
    sent: true,
  })
  const submitted = await moveBusinessApplication(tx, written, {
    to: 'submitted',
    changes: {
      submissions: sql`${kybApplications.submissions} + 1`,
      attempt: 0,
      nextAttemptAt: null,
      providerReference: null,
      requestedChange: null,
      submittedAt: input.now,
    },
    detail: { people: parties.length },
    actor: input.actor,
    requestId: input.requestId,
  })

  await input.audit({
    action: 'business.application.submitted',
    entity: { type: 'kyb_application', id: submitted.id },
    before: { state: application.state },
    after: {
      state: submitted.state,
      submission: submitted.submissions,
      people: parties.length,
    },
  })
  await append(tx, {
    aggregateType: BUSINESS_APPLICATION_AGGREGATE,
    aggregateId: submitted.id,
    type: BUSINESS_APPLICATION_EVENTS.submitted,
    key: String(submitted.submissions),
    payload: { submission: submitted.submissions },
  })
  return submitted
}
