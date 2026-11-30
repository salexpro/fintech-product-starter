import 'server-only'

import type { ProviderReviewReason } from '~domain/compliance/holds'
import type {
  CounterpartyKind,
  ScreeningDirection,
  ScreeningSubjectType,
} from '~domain/compliance/screening'
import type { AssetCode } from '~domain/money/assets'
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
}

/** What the provider says about one movement. */
export type ScreeningVerdict =
  /** Nothing found. `reference` is the provider's id for its check. */
  | { outcome: 'clear'; reference: string }
  /**
   * A person has to look. `reason` says why, in one of the reasons a
   * provider can give. `details` is whatever helps the reviewer, as
   * plain JSON. It is shown to ops and never to the customer.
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
   * for a request it will never accept.
   */
  screen(request: ScreeningProviderRequest): Promise<ScreeningVerdict>
}
