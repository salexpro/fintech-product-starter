import 'server-only'

import { and, eq } from 'drizzle-orm'

import {
  BUSINESS_APPLICATION_REASONS,
  type BusinessApplicationState,
} from '~domain/business/application'
import type { CheckOutcome } from '~domain/business/sandbox'
import {
  isPastCheckDeadline,
  nextCheckDelayMs,
} from '~domain/onboarding/application'
import type { Tx } from '~server/db/client'
import { kybParties, kybSendings } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { submissionOf } from '~server/onboarding/events'
import { reasonFromProvider } from '~server/onboarding/provider-reason'
import type { OutboxEvent } from '~server/outbox/handlers'
import { classifyProviderError, providerKey } from '~server/providers'
import { kybProvider, type KybFinding } from '~server/providers/kyb'

import {
  businessApplicationById,
  moveBusinessApplication,
  partiesOf,
  sendingOf,
  type BusinessApplication,
} from './applications'

// The background half of business onboarding: the outbox handlers that
// open a case with the provider and ask it what it found. Each locks
// the application and returns quietly when it has moved on.

const system = { type: 'system' } as const

/**
 * The application an event is about, locked, or null when the event is
 * for an earlier sending or the application is no longer in the state
 * the event expects.
 */
async function applicationFor(
  tx: Tx,
  event: OutboxEvent,
  state: BusinessApplicationState
): Promise<BusinessApplication | null> {
  const application = await businessApplicationById(tx, event.aggregateId, {
    lock: true,
  })
  return application?.state === state &&
    application.submissions === submissionOf(event.payload)
    ? application
    : null
}

/** Closes an application that ran out of time or of answers. */
export async function expireBusinessApplication(
  tx: Tx,
  application: BusinessApplication,
  reason: string,
  now: Date
): Promise<void> {
  await moveBusinessApplication(tx, application, {
    to: 'expired',
    changes: {
      nextAttemptAt: null,
      attempt: 0,
      requestedChange: null,
      decisionReason: reason,
      decidedAt: now,
    },
    reason,
    actor: system,
  })
}

/**
 * Calls the provider. A failure worth another try is thrown, so the
 * outbox tries the event again. After a final one the application is
 * closed as expired, and the applicant may start again. What the
 * provider said is not kept, as its words could name someone.
 */
async function ask<Result>(
  tx: Tx,
  application: BusinessApplication,
  now: Date,
  call: () => Promise<Result>
): Promise<Result | null> {
  try {
    return await call()
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable) throw error
    const { reason } = reasonFromProvider('failed', failure.code)
    await expireBusinessApplication(tx, application, reason, now)
    return null
  }
}

/** `kyb_application.submitted`: opens the case for this sending. */
export async function openBusinessCase(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const application = await applicationFor(tx, event, 'submitted')
  if (!application) return
  const sending = await sendingOf(tx, application.id, application.submissions)
  const { legalName, registrationNumber, country, registeredAddress } =
    sending ?? {}
  if (!legalName || !registrationNumber || !country || !registeredAddress) {
    // A sent application has them: kyb_sendings_sent_check
    throw new Error(`Application ${application.id} was sent without a company`)
  }
  const parties = await partiesOf(tx, application.id, application.submissions)

  const now = getRouteRuntime().now()
  const opened = await ask(tx, application, now, () =>
    kybProvider.get().openCase({
      key: providerKey(
        'kyb-case',
        application.id,
        String(application.submissions)
      ),
      applicationId: application.id,
      company: { legalName, registrationNumber, country, registeredAddress },
      parties: parties.map((party) => ({
        partyId: party.id,
        name: party.name,
        country: party.country,
        shareBps: party.shareBps,
        control: party.control,
        isApplicant: party.isApplicant,
      })),
      now,
    })
  )
  if (!opened) return
  await moveBusinessApplication(tx, application, {
    to: 'checking',
    changes: {
      providerReference: opened.reference,
      attempt: 0,
      nextAttemptAt: new Date(now.getTime() + nextCheckDelayMs(0)),
    },
    actor: system,
  })
}

/** A finding as it is stored: a reason the product knows, or its stand-in. */
function stored({ outcome, reason }: KybFinding): {
  outcome: CheckOutcome
  reason: string | null
} {
  return {
    outcome,
    reason:
      outcome === 'clear' ? null : reasonFromProvider('checked', reason).reason,
  }
}

/**
 * `kyb_application.check_due`: asks what the provider found, and once it
 * has reported on everyone, stores that and passes the application to a
 * reviewer, whatever it says.
 */
export async function askForFindings(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const application = await applicationFor(tx, event, 'checking')
  if (!application?.providerReference) return
  const reference = application.providerReference

  const now = getRouteRuntime().now()
  const result = await ask(tx, application, now, () =>
    kybProvider.get().getCase(reference, now)
  )
  if (!result) return
  if (result.status === 'pending') {
    if (isPastCheckDeadline(application.submittedAt, now)) {
      await expireBusinessApplication(
        tx,
        application,
        BUSINESS_APPLICATION_REASONS.timed_out,
        now
      )
    }
    return
  }

  const company = stored(result.company)
  const found = new Map(
    result.parties.map(({ partyId, finding }) => [partyId, stored(finding)])
  )
  await tx
    .update(kybSendings)
    .set({ companyOutcome: company.outcome, companyReason: company.reason })
    .where(
      and(
        eq(kybSendings.applicationId, application.id),
        eq(kybSendings.submission, application.submissions)
      )
    )
  const counts: Record<CheckOutcome, number> = { clear: 0, refer: 0, failed: 0 }
  counts[company.outcome] += 1
  for (const party of await partiesOf(
    tx,
    application.id,
    application.submissions
  )) {
    // Nobody passes a check that did not mention them
    const finding = found.get(party.id) ?? {
      outcome: 'failed' as const,
      reason: 'NOT_IN_ANSWER',
    }
    counts[finding.outcome] += 1
    await tx.update(kybParties).set(finding).where(eq(kybParties.id, party.id))
  }
  await moveBusinessApplication(tx, application, {
    to: 'in_review',
    changes: {
      nextAttemptAt: null,
      attempt: 0,
    },
    reason: BUSINESS_APPLICATION_REASONS.checked,
    detail: counts,
    actor: system,
  })
}
