import 'server-only'

import {
  PROVIDER_REVIEW_REASONS,
  type HoldReason,
  type ProviderReviewReason,
} from '~domain/compliance/holds'
import { houseRuleFor } from '~domain/compliance/rules'
import type {
  ScreeningDecision,
  ScreeningRequest,
} from '~domain/compliance/screening'
import type { Json } from '~domain/shared/json'
import { withoutNames } from '~domain/travel-rule/names'
import type { Tx } from '~server/db/client'
import { withDeadline } from '~server/providers/deadline'
import { classifyProviderError, ProviderError } from '~server/providers/errors'
import { providerKey } from '~server/providers/key'
import {
  SCREENING_PROVIDER_DEADLINE_MS,
  screeningProvider,
} from '~server/providers/screening'

import {
  latestHoldOf,
  lockScreeningSubject,
  openHold,
  type ScreeningHold,
} from './holds'
import type { ScreeningContext } from './screening'

const held = (hold: ScreeningHold): ScreeningDecision => ({
  outcome: 'hold',
  holdId: hold.id,
  reason: hold.reason,
})

/**
 * The key a subject's screening is always sent to the provider under:
 * `screening:<type>:<id>`. It names the step and the subject, never the
 * event that runs the check, so a retry, a requeue or a timeout that
 * is tried again reaches the provider's first check.
 */
export function screeningProviderKey(
  subject: ScreeningRequest['subject']
): string {
  return providerKey('screening', subject.type, subject.id)
}

/** What the provider found, in the words of a hold. */
type ProviderFinding = {
  /** Null when it found nothing. */
  reason: HoldReason | null
  /** Its id for the check. Null when it could not check. */
  reference: string | null
  /** What it said, for ops. */
  details: { [key: string]: Json }
}

const isProviderReviewReason = (
  value: unknown
): value is ProviderReviewReason =>
  typeof value === 'string' &&
  (PROVIDER_REVIEW_REASONS as readonly string[]).includes(value)

/**
 * The reason of a review in this app's words. An adapter maps its
 * vendor's categories onto the two reasons a provider can give, but
 * what arrives at run time is whatever the vendor sent. Free text would
 * fail the reason-code CHECK of the hold and of its first move, and
 * roll the caller back on every try. A reason this app does not list is
 * a review for a reason of the provider's own, with its words kept in
 * the details for ops.
 */
function reviewReasonOf(reason: unknown): {
  reason: ProviderReviewReason
  said?: { providerReason: string }
} {
  if (isProviderReviewReason(reason)) return { reason }
  const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
  return {
    reason: 'SCREENING_PROVIDER_REVIEW',
    said: { providerReason: String(text).slice(0, 500) },
  }
}

/**
 * Asks the provider about a request, for at most
 * SCREENING_PROVIDER_DEADLINE_MS. A failure worth another try, a
 * timeout among them, is thrown on. One that will not change is a
 * finding of its own, SCREENING_CHECK_FAILED: nothing was screened.
 */
async function askProvider(
  request: ScreeningRequest
): Promise<ProviderFinding> {
  // Outside the try: a key that cannot be made is a bug, not a
  // provider failure
  const key = screeningProviderKey(request.subject)
  const names = request.recipientName ? [request.recipientName] : []
  let verdict
  try {
    verdict = await withDeadline(
      'screening',
      SCREENING_PROVIDER_DEADLINE_MS,
      (signal) =>
        screeningProvider.get().screen({
          key,
          subject: request.subject,
          customerId: request.customerId,
          direction: request.direction,
          asset: request.asset,
          amount: request.amount,
          counterparty: request.counterparty,
          recipientName: request.recipientName,
          signal,
        })
    )
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable) {
      // The outbox keeps what is thrown, and a name must not be in it
      if (names.length === 0) throw error
      throw new ProviderError({
        code: failure.code,
        retryable: true,
        provider: 'screening',
        message: withoutNames(failure.message, names),
      })
    }
    return {
      reason: 'SCREENING_CHECK_FAILED',
      reference: null,
      details: {
        error: failure.code,
        message: withoutNames(failure.message, names),
      },
    }
  }
  if (verdict.outcome === 'clear') {
    return {
      reason: null,
      reference: verdict.reference,
      details: { outcome: 'clear' },
    }
  }
  const { reason, said } = reviewReasonOf(verdict.reason)
  return {
    reason,
    reference: verdict.reference,
    details: withoutNames({ ...verdict.details, ...said }, names),
  }
}

/**
 * The check behind `screen`: decides whether a movement of money goes
 * ahead or waits for a person, and opens the hold when it waits.
 *
 * In this order, in the caller's transaction:
 *
 * 1. **One check per subject at a time.** A second call for the same
 *    subject waits until the first has committed.
 * 2. **A subject that was held before is not screened again.** An open
 *    hold is returned as it is. A rejected one too: the movement was
 *    refused, and it stays held under that hold. A released one is
 *    clear, because a person already decided it, on a hold that had
 *    the provider's finding on it. So calling again never opens a
 *    second hold.
 * 3. **The house rules**, such as the review limit. They add a reason
 *    to hold. They never stand in for the provider.
 * 4. **The provider**, for every movement. Clear, or a review with its
 *    reason and reference.
 *
 * A movement that either of them flags gets one hold. The provider's
 * reason outranks a house rule, because it is the finding a reviewer
 * must read first, and the hold's details keep both.
 *
 * When the provider cannot answer:
 *
 * - A failure worth another try (an outage, a timeout, anything it did
 *   not recognise) is thrown, whether or not a house rule applies. A
 *   provider that has not answered after SCREENING_PROVIDER_DEADLINE_MS
 *   has timed out, so it never holds the transaction open. The
 *   caller's transaction rolls back and its outbox event is retried. A
 *   movement is never passed or held unscreened because the provider
 *   was down.
 * - A failure that will not change opens a hold with the reason
 *   SCREENING_CHECK_FAILED, so a person decides in place of the check.
 */
export async function checkScreening(
  tx: Tx,
  request: ScreeningRequest,
  context: ScreeningContext
): Promise<ScreeningDecision> {
  await lockScreeningSubject(tx, request.subject)

  const earlier = await latestHoldOf(tx, request.subject)
  if (earlier) {
    return earlier.state === 'released' ? { outcome: 'clear' } : held(earlier)
  }

  const rule = houseRuleFor(request)
  const provider = await askProvider(request)

  const reason = provider.reason ?? rule?.reason
  if (!reason) return { outcome: 'clear' }
  return held(
    await openHold(tx, {
      request,
      reason,
      providerReference: provider.reference ?? undefined,
      details: { ...rule?.details, provider: provider.details },
      context,
    })
  )
}
