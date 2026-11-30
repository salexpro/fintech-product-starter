import 'server-only'

import { houseRuleFor } from '~domain/compliance/rules'
import type {
  ScreeningDecision,
  ScreeningRequest,
} from '~domain/compliance/screening'
import type { Tx } from '~server/db/client'
import { classifyProviderError } from '~server/providers/errors'
import { screeningProvider } from '~server/providers/screening'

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

/** The key a subject's screening is always sent to the provider under. */
export function screeningProviderKey(
  subject: ScreeningRequest['subject']
): string {
  return `screening:${subject.type}:${subject.id}`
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
 *    clear, because a person already decided it. So calling again
 *    never opens a second hold.
 * 3. **The house rules**, such as the review limit. They need no
 *    provider, and they hold whatever a provider would say.
 * 4. **The provider.** Clear, or a review with its reason and
 *    reference.
 *
 * When the provider cannot answer:
 *
 * - A failure worth another try (an outage, a timeout, anything it did
 *   not recognise) is thrown. The caller's transaction rolls back and
 *   its outbox event is retried. A movement is never passed unscreened
 *   because the provider was down.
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
  if (rule) {
    return held(
      await openHold(tx, {
        request,
        reason: rule.reason,
        details: rule.details,
        context,
      })
    )
  }

  let verdict
  try {
    verdict = await screeningProvider.get().screen({
      key: screeningProviderKey(request.subject),
      subject: request.subject,
      customerId: request.customerId,
      direction: request.direction,
      asset: request.asset,
      amount: request.amount,
      counterparty: request.counterparty,
    })
  } catch (error) {
    const failure = classifyProviderError(error)
    if (failure.retryable) throw error
    return held(
      await openHold(tx, {
        request,
        reason: 'SCREENING_CHECK_FAILED',
        details: {
          provider: { error: failure.code, message: failure.message },
        },
        context,
      })
    )
  }

  if (verdict.outcome === 'clear') return { outcome: 'clear' }
  return held(
    await openHold(tx, {
      request,
      reason: verdict.reason,
      providerReference: verdict.reference,
      details: { provider: verdict.details ?? {} },
      context,
    })
  )
}
