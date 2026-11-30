import type { HoldReason } from './holds'

/**
 * What people are told about a hold. There are two audiences, and they
 * are told different things on purpose.
 *
 * - The customer learns that their request is being reviewed and when
 *   to expect an answer. Never why: naming a screening rule, a list or
 *   a provider would tell someone who is being looked at what to change
 *   next time.
 * - Ops learns the plain meaning of the reason, to decide the hold.
 */

/** What a customer may be shown while their request is held. */
export interface HoldCustomerCopy {
  /** A few words, for a status or a timeline step. */
  title: string
  /** One or two sentences under it. */
  description: string
}

/** How long a review usually takes. Part of what the customer is told. */
export const HOLD_REVIEW_EXPECTED = 'one business day'

const IN_REVIEW: HoldCustomerCopy = Object.freeze({
  title: 'In review',
  description: `We are reviewing this request. Most reviews are done within ${HOLD_REVIEW_EXPECTED}, and you do not need to do anything.`,
})

/**
 * Every reason, and the one thing a customer may be shown for it. Each
 * entry is the same neutral text. The map exists so that adding a
 * reason means deciding its customer text here, and a test fails for a
 * reason that says more than the others.
 */
export const HOLD_CUSTOMER_COPY: Record<HoldReason, HoldCustomerCopy> = {
  SCREENING_AMOUNT_LIMIT: IN_REVIEW,
  SCREENING_COUNTERPARTY_WATCHED: IN_REVIEW,
  SCREENING_PROVIDER_REVIEW: IN_REVIEW,
  SCREENING_CHECK_FAILED: IN_REVIEW,
}

/**
 * What to tell a customer whose request is held. It answers with the
 * same neutral text for every reason, and for a reason this build does
 * not know, so nothing about the cause can reach the customer through
 * the wording.
 *
 * Pass the reason anyway: the caller then has no reason to look it up
 * and show it another way.
 */
export function holdCustomerCopy(reason?: string | null): HoldCustomerCopy {
  if (reason != null && Object.hasOwn(HOLD_CUSTOMER_COPY, reason)) {
    return HOLD_CUSTOMER_COPY[reason as HoldReason]
  }
  return IN_REVIEW
}

/** What a reason means, for the people who decide the hold. */
export interface HoldOpsCopy {
  /** A few words, for a row in a list. */
  label: string
  /** The plain meaning, and what to look at. */
  meaning: string
}

/** Every reason, in words for ops. Never shown to a customer. */
export const HOLD_OPS_COPY: Record<HoldReason, HoldOpsCopy> = {
  SCREENING_AMOUNT_LIMIT: {
    label: 'Over the review limit',
    meaning:
      'The amount is over the review limit for this asset. Check that the movement fits what is known about the customer.',
  },
  SCREENING_COUNTERPARTY_WATCHED: {
    label: 'Watched counterparty',
    meaning:
      'The screening provider knows the other side of this movement from a watch list. Check the match before any money moves.',
  },
  SCREENING_PROVIDER_REVIEW: {
    label: 'Provider asked for a review',
    meaning:
      'The screening provider asked for a person to look at this movement. Its reference is on the hold.',
  },
  SCREENING_CHECK_FAILED: {
    label: 'Screening could not finish',
    meaning:
      'The screening provider could not check this movement and will not on another try. Nothing was screened, so a person decides.',
  },
}

/** The ops words for a reason, with a fallback for one this build does not know. */
export function holdOpsCopy(reason: string): HoldOpsCopy {
  return Object.hasOwn(HOLD_OPS_COPY, reason)
    ? HOLD_OPS_COPY[reason as HoldReason]
    : {
        label: 'Held for review',
        meaning: `Held for a reason this version has no words for: ${reason}.`,
      }
}
