import 'server-only'

import { eq, sql } from 'drizzle-orm'

import { CUSTOMER_ERROR_CODES, isVerified } from '~domain/customers/customer'
import {
  INFO_REQUEST_COPY,
  INFO_REQUEST_FIELD,
  isInfoRequestMet,
  missingAnswers,
  type DraftAnswers,
  type OnboardingAnswers,
} from '~domain/onboarding/answers'
import {
  APPLICATION_AGGREGATE,
  isEditableApplication,
  mayStartApplication,
  OPEN_APPLICATION_STATES,
} from '~domain/onboarding/application'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { Customer } from '~server/customers/customers'
import type { Tx } from '~server/db/client'
import { customers, kycApplications } from '~server/db/schema'
import type { RouteAuditEntry } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions'

import {
  answerColumns,
  latestApplicationOf,
  moveApplication,
  openApplicationOf,
  type Application,
  type ApplicationActor,
} from './applications'
import { APPLICATION_EVENTS } from './events'

/**
 * What the customer's two writes need from their route. A save takes
 * the answers of a draft, which may be partial. A sending takes all of
 * them.
 */
export interface CustomerWriteInput<
  Answers extends DraftAnswers = OnboardingAnswers,
> {
  customer: Customer
  answers: Answers
  /** The person, as `{ type: 'user', id }`. */
  actor: ApplicationActor
  /** Writes an audit row in the route's transaction. */
  audit: (entry: RouteAuditEntry) => Promise<unknown>
  requestId: string
  now: Date
}

const refuse = (
  status: number,
  code: (typeof ONBOARDING_ERROR_CODES)[keyof typeof ONBOARDING_ERROR_CODES],
  detail: string
) => new ApiProblem({ status, code, detail })

/**
 * Refuses a business: it applies as one (src/server/business). The row
 * is locked against a change of kind until the write commits, so an
 * application for oneself and one for a business sent at the same
 * moment come one after the other, and the second is refused.
 */
async function assertPerson(tx: Tx, customerId: string): Promise<void> {
  const [customer] = await tx
    .select({ kind: customers.kind })
    .from(customers)
    .where(eq(customers.id, customerId))
    .for('key share')
  if (customer?.kind === 'person') return
  throw new ApiProblem({
    status: 409,
    code: CUSTOMER_ERROR_CODES.is_business,
    detail:
      'This account is for a business, which is verified by its business application.',
  })
}

/**
 * The application the person can write to: the open one, locked, or a
 * new draft when there is none and one may be started. Refuses a
 * customer who is verified already and one whose last application was
 * declined for good.
 */
async function writableApplication(
  tx: Tx,
  input: CustomerWriteInput<DraftAnswers>
): Promise<{ application: Application; started: boolean }> {
  const { customer } = input
  await assertPerson(tx, customer.id)
  const verified = () =>
    refuse(
      409,
      ONBOARDING_ERROR_CODES.already_verified,
      'Your identity is verified already. There is nothing to send.'
    )
  if (isVerified(customer)) throw verified()

  const open = await openApplicationOf(tx, customer.id, { lock: true })
  if (open) return { application: open, started: false }

  const latest = await latestApplicationOf(tx, customer.id)
  // Approved while this request waited for the row
  if (latest?.state === 'approved') throw verified()
  // Opened by another request after the read above, which found none.
  // Its row is locked now, as the one found first would have been.
  if (latest && OPEN_APPLICATION_STATES.includes(latest.state)) {
    const opened = await openApplicationOf(tx, customer.id, { lock: true })
    if (opened) return { application: opened, started: false }
  }
  if (!mayStartApplication(latest)) {
    throw refuse(
      409,
      ONBOARDING_ERROR_CODES.closed,
      'Your last application was declined, and we cannot take a new one.'
    )
  }

  // The partial unique index allows one open application. Of two
  // starts at the same moment, the second waits for the first, inserts
  // nothing, and then writes to the draft the first one made.
  const [inserted] = await tx
    .insert(kycApplications)
    .values({ customerId: customer.id, ...answerColumns(input.answers) })
    .onConflictDoNothing()
    .returning()
  if (!inserted) {
    const winner = await openApplicationOf(tx, customer.id, { lock: true })
    if (!winner) throw new Error('The open application could not be read')
    return { application: winner, started: false }
  }

  await recordTransition(tx, {
    aggregateType: APPLICATION_AGGREGATE,
    aggregateId: inserted.id,
    from: null,
    to: inserted.state,
    actor: input.actor,
    requestId: input.requestId,
  })
  await input.audit({
    action: 'onboarding.application.started',
    entity: { type: 'kyc_application', id: inserted.id },
    after: { state: inserted.state },
  })
  return { application: inserted, started: true }
}

function assertEditable(application: Application) {
  if (!isEditableApplication(application.state)) {
    throw refuse(
      409,
      ONBOARDING_ERROR_CODES.locked,
      'Your application is being checked. You cannot change it until it comes back.'
    )
  }
}

/**
 * Starts an application or changes the answers of the open one, and
 * sends nothing. For "save and finish later", and for the answer a
 * check asked for before it is sent.
 */
export async function saveDraft(
  tx: Tx,
  input: CustomerWriteInput<DraftAnswers>
): Promise<Application> {
  const { application, started } = await writableApplication(tx, input)
  if (started) return application
  assertEditable(application)
  // Only a draft may be partial. After a sending, the person changes
  // their answers and leaves none out.
  const missing =
    application.state === 'draft' ? [] : missingAnswers(input.answers)
  if (missing.length > 0) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail:
        'Your application was sent once, so every question needs an answer.',
      errors: missing,
    })
  }

  const [saved] = await tx
    .update(kycApplications)
    .set(answerColumns(input.answers))
    .where(eq(kycApplications.id, application.id))
    .returning()
  await input.audit({
    action: 'onboarding.application.saved',
    entity: { type: 'kyc_application', id: application.id },
    after: { state: saved.state },
  })
  return saved
}

/**
 * Sends the answers for a check: saves them on the open application,
 * or on a new one, and moves it to `submitted`. The event appended
 * with it opens the provider's check, so the caller kicks background
 * work once this has returned.
 *
 * After a check asked for one more thing, the answers have to hold it.
 */
export async function submitApplication(
  tx: Tx,
  input: CustomerWriteInput
): Promise<Application> {
  const { application } = await writableApplication(tx, input)
  assertEditable(application)

  const request = application.requestedInfo
  if (!isInfoRequestMet(input.answers, request)) {
    // Only reached with a request, which isInfoRequestMet passes when null
    const field = INFO_REQUEST_FIELD[request!]
    throw new ApiProblem({
      status: 422,
      code: ONBOARDING_ERROR_CODES.info_missing,
      detail: 'Answer the question the check asked, then send again.',
      errors: [{ path: field, message: INFO_REQUEST_COPY[request!].missing }],
    })
  }

  const submitted = await moveApplication(tx, application, {
    to: 'submitted',
    changes: {
      ...answerColumns(input.answers),
      declaredExposed:
        application.declaredExposed || input.answers.politicallyExposed,
      submissions: sql`${kycApplications.submissions} + 1`,
      attempt: 0,
      nextAttemptAt: null,
      requestedInfo: null,
      providerReference: null,
      checkUrl: null,
      submittedAt: input.now,
    },
    actor: input.actor,
    requestId: input.requestId,
  })

  await input.audit({
    action: 'onboarding.application.submitted',
    entity: { type: 'kyc_application', id: submitted.id },
    before: { state: application.state },
    after: { state: submitted.state, submission: submitted.submissions },
  })
  await append(tx, {
    aggregateType: APPLICATION_AGGREGATE,
    aggregateId: submitted.id,
    type: APPLICATION_EVENTS.submitted,
    key: String(submitted.submissions),
    payload: { submission: submitted.submissions },
  })
  return submitted
}
