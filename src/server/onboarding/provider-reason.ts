import 'server-only'

import { FINDING_REASONS } from '~domain/business/sandbox'
import {
  APPLICATION_REASONS,
  DECLINE_REASON_CODES,
  REFERRAL_REASONS,
} from '~domain/onboarding/application'
import { PROVIDER_ERROR_CODES } from '~server/providers/errors'

/** The longest part of a provider's own words kept with a move. */
const PROVIDER_REASON_MAX_LENGTH = 200

/** The codes the product knows, for each kind of reason a provider gives. */
const KNOWN: Record<ProviderOutcome, readonly string[]> = {
  declined: DECLINE_REASON_CODES,
  failed: Object.values(PROVIDER_ERROR_CODES),
  checked: Object.keys(FINDING_REASONS),
}

/**
 * What a provider gave its reason for: a decline, a failed call, or a
 * finding about a business or one of its people.
 */
export type ProviderOutcome = 'declined' | 'failed' | 'checked'

export interface ProviderReason {
  /**
   * A code the product knows, safe for every column that holds a
   * reason: the application's `outcome_reason` and the transitions log.
   */
  reason: string
  /**
   * What the provider said, when it is not that code: for the `detail`
   * of the move, for staff. Null when there is nothing more to keep.
   */
  providerReason: string | null
}

/**
 * Turns the reason the identity provider gives for a decline or a
 * failed call into a code the product knows.
 *
 * A real provider can answer with a sentence, or with codes of its own.
 * Neither may reach a column whose CHECK takes only reason codes, and a
 * code the product does not know means nothing to staff or to a report.
 * So a reason off the product's lists is stored as PROVIDER_REJECTED,
 * and the provider's own words go next to it, in the move's detail as
 * `providerReason`, cut to 200 characters. The customer is told none of
 * them (customerDeclineReason).
 */
export function reasonFromProvider(
  outcome: ProviderOutcome,
  given: unknown
): ProviderReason {
  const text = typeof given === 'string' ? given.trim() : ''
  if (KNOWN[outcome].includes(text)) {
    return { reason: text, providerReason: null }
  }
  return {
    reason: PROVIDER_ERROR_CODES.rejected,
    providerReason: providerWords(given),
  }
}

/**
 * What a provider said, trimmed and cut to 200 characters, for the
 * detail of a move. Null for anything that is not words.
 */
export function providerWords(given: unknown): string | null {
  const text = typeof given === 'string' ? given.trim() : ''
  return text === '' ? null : text.slice(0, PROVIDER_REASON_MAX_LENGTH)
}

/** The detail of a move that keeps the provider's words, if any. */
export const providerReasonDetail = ({ providerReason }: ProviderReason) =>
  providerReason === null ? undefined : { providerReason }

/** The provider's words kept in a move's detail, or null. */
export function providerReasonOf(detail: unknown): string | null {
  if (typeof detail !== 'object' || detail === null) return null
  const { providerReason } = detail as { providerReason?: unknown }
  return typeof providerReason === 'string' ? providerReason : null
}

/**
 * Why the provider passed an application to staff, as a code the product
 * knows. What it said otherwise is dropped, as its words could name someone.
 */
export const referralReasonOf = (given: unknown): string =>
  typeof given === 'string' && Object.hasOwn(REFERRAL_REASONS, given)
    ? given
    : APPLICATION_REASONS.referred
