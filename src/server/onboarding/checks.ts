import 'server-only'

import {
  APPLICATION_REASONS,
  isPastCheckDeadline,
  isPolledApplication,
  nextCheckDelayMs,
} from '~domain/onboarding/application'
import { completeAnswers } from '~domain/onboarding/answers'
import { isReasonCode } from '~domain/shared/reason-code'
import { verifyCustomer } from '~server/customers/changes'
import type { Tx } from '~server/db/client'
import { getRouteRuntime } from '~server/http/runtime'
import type { OutboxEvent } from '~server/outbox/handlers'
import {
  classifyProviderError,
  PROVIDER_ERROR_CODES,
  providerKey,
} from '~server/providers'
import { kycProvider, type KycResult } from '~server/providers/kyc'

import {
  answersOf,
  applicationById,
  moveApplication,
  type Application,
} from './applications'
import { submissionOf } from './events'

// The background half of onboarding: the outbox handlers that open a
// check with the provider and ask it for the result. Each one locks the
// application, returns quietly when the application has moved on (an
// event can be delivered again), and lets the machine decide the move.

const system = { type: 'system' } as const

const after = (now: Date, ms: number) => new Date(now.getTime() + ms)

/**
 * The application an event is about, locked, or null when the event is
 * for an earlier submission or the application is no longer where the
 * event expects it.
 */
async function applicationFor(
  tx: Tx,
  event: OutboxEvent,
  expects: (application: Application) => boolean
): Promise<Application | null> {
  const application = await applicationById(tx, event.aggregateId, {
    lock: true,
  })
  if (!application) return null
  if (submissionOf(event.payload) !== application.submissions) return null
  return expects(application) ? application : null
}

/**
 * Closes an application after a provider failure that trying again
 * will not fix. It ends as expired, so the person may start again.
 */
async function giveUp(
  tx: Tx,
  application: Application,
  code: string,
  now: Date
) {
  await moveApplication(tx, application, {
    to: 'expired',
    changes: {
      nextAttemptAt: null,
      attempt: 0,
      outcomeReason: code,
      decidedAt: now,
    },
    reason: code,
    actor: system,
  })
}

/**
 * Closes an application whose check has passed the seven-day deadline
 * without a final answer: the net under a provider that never answers.
 * It ends as expired, so the person may start again. The handler that
 * polls applies it, and so does the sweeper, which also reaches an
 * application whose poll is not handled.
 */
export async function closeOverdueCheck(
  tx: Tx,
  application: Application,
  now: Date
) {
  await moveApplication(tx, application, {
    to: 'expired',
    changes: {
      nextAttemptAt: null,
      attempt: 0,
      outcomeReason: APPLICATION_REASONS.check_timed_out,
      decidedAt: now,
    },
    reason: APPLICATION_REASONS.check_timed_out,
    actor: system,
  })
}

/**
 * Calls the provider. A failure worth another try is thrown, so the
 * outbox retries the event with a growing wait. A final one is returned
 * as its code.
 */
async function callProvider<Result>(
  call: () => Promise<Result>
): Promise<{ ok: true; result: Result } | { ok: false; code: string }> {
  try {
    return { ok: true, result: await call() }
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable) throw error
    return {
      ok: false,
      code: isReasonCode(failure.code)
        ? failure.code
        : PROVIDER_ERROR_CODES.rejected,
    }
  }
}

/**
 * `kyc_application.submitted`: opens the provider's check for this
 * submission and stores where the person finishes it. The provider's
 * idempotency key names the application and the submission
 * (`kyc-session:<applicationId>:<submission>`), never the event, so a
 * run after a crash, a retry or a requeue under a fresh event gets the
 * same session back. A new sending after a request for more is a new
 * submission, and opens a new check.
 */
export async function openCheck(tx: Tx, event: OutboxEvent): Promise<void> {
  const application = await applicationFor(
    tx,
    event,
    (found) => found.state === 'submitted'
  )
  if (!application) return

  // A sent application has every answer: the database holds it to that
  const answers = completeAnswers(answersOf(application))
  if (!answers) {
    throw new Error(
      `Application ${application.id} was sent without its answers`
    )
  }

  const now = getRouteRuntime().now()
  const call = await callProvider(() =>
    kycProvider.get().createSession({
      key: providerKey(
        'kyc-session',
        application.id,
        String(application.submissions)
      ),
      applicationId: application.id,
      customerId: application.customerId,
      answers,
      now,
    })
  )
  if (!call.ok) return giveUp(tx, application, call.code, now)

  const session = call.result
  await moveApplication(tx, application, {
    to: 'hosted_check',
    changes: {
      providerReference: session.reference,
      checkUrl: session.checkUrl,
      attempt: 0,
      nextAttemptAt: after(now, nextCheckDelayMs(0)),
    },
    detail: { reference: session.reference },
    actor: system,
  })
}

/** The move a result of the provider calls for, if any. */
async function applyResult(
  tx: Tx,
  application: Application,
  result: KycResult,
  now: Date
): Promise<void> {
  const stop = { nextAttemptAt: null, attempt: 0 }
  switch (result.status) {
    case 'pending': {
      if (isPastCheckDeadline(application.submittedAt, now)) {
        await closeOverdueCheck(tx, application, now)
        return
      }
      // The person is done and the provider is deciding. Ask often
      // again, since the answer is close.
      if (
        result.waitingFor === 'provider' &&
        application.state === 'hosted_check'
      ) {
        await moveApplication(tx, application, {
          to: 'checking',
          changes: {
            attempt: 0,
            nextAttemptAt: after(now, nextCheckDelayMs(0)),
          },
          actor: system,
        })
      }
      return
    }
    case 'approved': {
      await moveApplication(tx, application, {
        to: 'approved',
        changes: { ...stop, outcomeReason: null, decidedAt: now },
        actor: system,
      })
      // In the same transaction, so what the customer may do changes
      // with the state and never before or after it
      await verifyCustomer(tx, {
        customerId: application.customerId,
        actor: system,
        at: now,
      })
      return
    }
    case 'needs_info':
      await moveApplication(tx, application, {
        to: 'needs_info',
        changes: { ...stop, requestedInfo: result.request },
        reason: APPLICATION_REASONS.info_requested,
        detail: { request: result.request },
        actor: system,
      })
      return
    case 'in_review':
      await moveApplication(tx, application, {
        to: 'in_review',
        changes: stop,
        reason: APPLICATION_REASONS.referred,
        actor: system,
      })
      return
    case 'rejected': {
      const reason = isReasonCode(result.reason)
        ? result.reason
        : PROVIDER_ERROR_CODES.rejected
      await moveApplication(tx, application, {
        to: 'rejected',
        changes: {
          ...stop,
          outcomeReason: reason,
          retryAllowed: result.retryAllowed,
          decidedAt: now,
        },
        reason,
        actor: system,
      })
      return
    }
    case 'expired':
      await moveApplication(tx, application, {
        to: 'expired',
        changes: {
          ...stop,
          outcomeReason: APPLICATION_REASONS.check_expired,
          decidedAt: now,
        },
        reason: APPLICATION_REASONS.check_expired,
        actor: system,
      })
      return
  }
}

/**
 * `kyc_application.check_due`: asks the provider where the check
 * stands and moves the application to match. An answer that is not
 * final yet changes nothing: the sweeper has already said when to ask
 * again.
 */
export async function askForResult(tx: Tx, event: OutboxEvent): Promise<void> {
  const application = await applicationFor(tx, event, (found) =>
    isPolledApplication(found.state)
  )
  if (!application?.providerReference) return
  const reference = application.providerReference

  const now = getRouteRuntime().now()
  const call = await callProvider(() =>
    kycProvider.get().getResult(reference, now)
  )
  if (!call.ok) return giveUp(tx, application, call.code, now)
  await applyResult(tx, application, call.result, now)
}
