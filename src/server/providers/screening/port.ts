import 'server-only'

import type { ProviderReviewReason } from '~domain/compliance/holds'
import type {
  CounterpartyKind,
  ScreeningDirection,
  ScreeningSubjectType,
} from '~domain/compliance/screening'
import type { AssetCode } from '~domain/money/assets'
import { PROVIDER_DEADLINE_MS } from '~domain/providers/kinds'
import type { Json } from '~domain/shared/json'

/**
 * The screening port: what the app asks of a service that checks a
 * movement of money against sanctions lists and risk rules. It is in
 * the app's words and knows no vendor.
 *
 * The app asks once per movement, before any money leaves, from the
 * check behind `screen` in src/server/compliance. See
 * docs/providers/screening.md.
 */

/**
 * How long the app waits for the provider to screen one movement. The
 * call is made in the transaction of the flow that asks, with the
 * subject locked, so a provider that hangs must not hold them open.
 * Past this the call counts as a timeout, which is retried like an
 * outage.
 */
export const SCREENING_PROVIDER_DEADLINE_MS = PROVIDER_DEADLINE_MS.screening

/** One movement, as it is handed to the provider. */
export interface ScreeningProviderRequest {
  /**
   * The idempotency key of the call. The same movement is always sent
   * under the same key, so a call that is repeated after a crash gets
   * the first answer and starts no second case on the provider's side.
   */
  key: string
  subject: { type: ScreeningSubjectType; id: string }
  customerId: string
  direction: ScreeningDirection
  asset: AssetCode
  /** Minor units of the asset. */
  amount: bigint
  /** The other side, with its whole reference. Null when there is none. */
  counterparty: { kind: CounterpartyKind; reference: string } | null
  /**
   * The person who receives a send, when it is not the customer. An
   * adapter must not repeat it in an error or in `details`. The app
   * takes it out of both in any case.
   */
  recipientName?: string
  /**
   * Aborted when the app stops waiting, at
   * SCREENING_PROVIDER_DEADLINE_MS. Hand it to the vendor request.
   */
  signal?: AbortSignal
}

/** What the provider says about one movement. */
export type ScreeningVerdict =
  /** Nothing found. `reference` is the provider's id for its check. */
  | { outcome: 'clear'; reference: string }
  /**
   * A person has to look. `reason` says why, in one of the reasons a
   * provider can give. `details` is whatever helps the reviewer, as
   * plain JSON. It is shown to ops and never to the customer: what
   * holdDetailsForOps knows, such as the name a watch list has for the
   * other side (`listedAs`) and what kind of `list` it is.
   */
  | {
      outcome: 'review'
      reason: ProviderReviewReason
      reference: string
      details?: { [key: string]: Json }
    }

export interface ScreeningPort {
  /**
   * Screens one movement. Throws ProviderError when the provider could
   * not answer: retryable for an outage or a timeout, not retryable
   * for a request it will never accept. The app waits for it at most
   * SCREENING_PROVIDER_DEADLINE_MS.
   */
  screen(request: ScreeningProviderRequest): Promise<ScreeningVerdict>
}
