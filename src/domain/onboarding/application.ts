import { defineStateMachine } from '../shared/state-machine'

/**
 * An application to have one's identity verified, and the states it
 * moves through. These are the product's own states, for the database,
 * the background work and staff. What a customer is shown is a shorter
 * list, worked out from these in status.ts.
 */
export const APPLICATION_STATES = [
  /** The answers are saved and have not been sent. */
  'draft',
  /** Sent. A check with the provider is being opened. */
  'submitted',
  /** The provider's check is open and waits for the person to finish it. */
  'hosted_check',
  /** The person has done their part. The provider is deciding. */
  'checking',
  /** The provider asked for one more thing. The person answers and sends again. */
  'needs_info',
  /** A member of staff decides: the provider could not, or must not alone. */
  'in_review',
  /** The end, and the customer is verified. */
  'approved',
  /** The end. Whether a new application may follow is on the record. */
  'rejected',
  /** The end. The check was not finished in time. A new application may follow. */
  'expired',
] as const
export type ApplicationState = (typeof APPLICATION_STATES)[number]

export const applicationMachine = defineStateMachine({
  name: 'kyc_application',
  states: APPLICATION_STATES,
  initial: 'draft',
  transitions: {
    draft: ['submitted'],
    // Expired from here means the provider could not open a check at all
    submitted: ['hosted_check', 'expired'],
    // An answer can be ready by the first time the provider is asked,
    // so every outcome can follow this state directly
    hosted_check: [
      'checking',
      'approved',
      'needs_info',
      'in_review',
      'rejected',
      'expired',
    ],
    checking: ['approved', 'needs_info', 'in_review', 'rejected', 'expired'],
    needs_info: ['submitted'],
    in_review: ['approved', 'rejected'],
  },
  terminal: ['approved', 'rejected', 'expired'],
})

/** The name of the record in the outbox, the transitions log and the audit log. */
export const APPLICATION_AGGREGATE = 'kyc_application'

/**
 * The states of an application that is still going. A customer has at
 * most one, and a unique index in the database says so too.
 */
export const OPEN_APPLICATION_STATES = APPLICATION_STATES.filter(
  (state) => !applicationMachine.isTerminal(state)
)

/** The states in which the person can change their answers. */
export const EDITABLE_APPLICATION_STATES: readonly ApplicationState[] = [
  'draft',
  'needs_info',
]

/** The states in which the sweeper asks the provider where the check stands. */
export const POLLED_APPLICATION_STATES: readonly ApplicationState[] = [
  'hosted_check',
  'checking',
]

/**
 * The states that background work moves on without anyone acting. A
 * status poll keeps that work going while the record is in one.
 */
export const BACKGROUND_APPLICATION_STATES: readonly ApplicationState[] = [
  'submitted',
  ...POLLED_APPLICATION_STATES,
]

const includes = (list: readonly ApplicationState[], state: ApplicationState) =>
  list.includes(state)

export const isOpenApplication = (state: ApplicationState) =>
  !applicationMachine.isTerminal(state)
export const isEditableApplication = (state: ApplicationState) =>
  includes(EDITABLE_APPLICATION_STATES, state)
export const isPolledApplication = (state: ApplicationState) =>
  includes(POLLED_APPLICATION_STATES, state)
export const isBackgroundApplication = (state: ApplicationState) =>
  includes(BACKGROUND_APPLICATION_STATES, state)

/** The part of an application the rules look at. */
export interface ApplicationFacts {
  state: ApplicationState
  /** After a decline: whether a new application may follow. */
  retryAllowed: boolean
}

/**
 * Whether a customer whose latest application is this one may start a
 * new one. Never while one is open, never after an approval, after a
 * decline only when the decline allows it, and always after an expiry.
 */
export function mayStartApplication(latest: ApplicationFacts | null): boolean {
  if (latest === null) return true
  switch (latest.state) {
    case 'expired':
      return true
    case 'rejected':
      return latest.retryAllowed
    default:
      return false
  }
}

/**
 * Why an application was declined, as reason codes. A member of staff
 * picks one when they reject, and the mock provider answers with two
 * of them. Each says whether the person may apply again.
 *
 * `shownToCustomer` is whether the customer is told the reason. Some
 * reasons must stay inside: telling a person that fraud is suspected
 * helps nobody but a fraudster.
 */
export const DECLINE_REASONS = {
  DOCUMENT_UNREADABLE: {
    label: 'The document could not be read',
    retryAllowed: true,
    shownToCustomer: true,
  },
  DETAILS_DO_NOT_MATCH: {
    label: 'The details do not match the document',
    retryAllowed: true,
    shownToCustomer: true,
  },
  INFORMATION_INCOMPLETE: {
    label: 'Something that was asked for is missing',
    retryAllowed: true,
    shownToCustomer: true,
  },
  OUTSIDE_RISK_POLICY: {
    label: 'Outside what the risk policy allows',
    retryAllowed: false,
    shownToCustomer: false,
  },
  SUSPECTED_FRAUD: {
    label: 'Fraud is suspected',
    retryAllowed: false,
    shownToCustomer: false,
  },
} as const satisfies Record<
  string,
  { label: string; retryAllowed: boolean; shownToCustomer: boolean }
>
export type DeclineReason = keyof typeof DECLINE_REASONS

export const DECLINE_REASON_CODES = Object.keys(DECLINE_REASONS) as [
  DeclineReason,
  ...DeclineReason[],
]

export function isDeclineReason(value: unknown): value is DeclineReason {
  return typeof value === 'string' && Object.hasOwn(DECLINE_REASONS, value)
}

/** The decline reasons a customer may be told, and the words for each. */
export const CUSTOMER_DECLINE_REASON_COPY = {
  DOCUMENT_UNREADABLE: 'The document in your check could not be read.',
  DETAILS_DO_NOT_MATCH:
    'Your answers did not match the document in your check.',
  INFORMATION_INCOMPLETE: 'Something we asked for was missing.',
} as const satisfies Partial<Record<DeclineReason, string>>
export type CustomerDeclineReason = keyof typeof CUSTOMER_DECLINE_REASON_COPY

export const CUSTOMER_DECLINE_REASONS = Object.keys(
  CUSTOMER_DECLINE_REASON_COPY
) as [CustomerDeclineReason, ...CustomerDeclineReason[]]

/**
 * The reason a customer is told for the outcome of their application,
 * or null. Anything that is not on the short list above stays inside,
 * including a code this build does not know.
 */
export function customerDeclineReason(
  reason: string | null
): CustomerDeclineReason | null {
  return isDeclineReason(reason) && DECLINE_REASONS[reason].shownToCustomer
    ? (reason as CustomerDeclineReason)
    : null
}

/** Reason codes the flow itself gives a move, next to the decline reasons. */
export const APPLICATION_REASONS = {
  /** The provider said the check ran out of time. */
  check_expired: 'CHECK_EXPIRED',
  /** The provider never gave a final answer, and the flow stopped asking. */
  check_timed_out: 'CHECK_TIMED_OUT',
  /** The provider asked for one more answer. */
  info_requested: 'INFO_REQUESTED',
  /** The provider could not decide and passed it to staff. */
  referred: 'REFERRED_TO_REVIEW',
  /**
   * The provider asked for one more thing that the product has no
   * question for, so a member of staff decides instead.
   */
  info_request_unknown: 'INFO_REQUEST_UNKNOWN',
  /**
   * The check passed, and the person says they are politically exposed. A
   * member of staff decides about them, never the provider alone.
   */
  declared_exposed: 'DECLARED_EXPOSED',
} as const

/**
 * Why a provider passed an application to staff, in words for them. An
 * adapter maps its vendor's codes onto these.
 */
export const REFERRAL_REASONS = {
  DOCUMENT_UNREADABLE: `${DECLINE_REASONS.DOCUMENT_UNREADABLE.label}.`,
  FACE_NOT_MATCHED: 'The face does not match the photo in the document.',
  // As a finding about someone behind a business has it (business/sandbox.ts)
  POSSIBLE_LIST_MATCH: 'The name is close to one on a sanctions list.',
  DUPLICATE_DETAILS: 'Another account has the same details.',
} as const satisfies Record<string, string>
export type ReferralReason = keyof typeof REFERRAL_REASONS

/**
 * How long the flow keeps asking a provider about one submission
 * before it gives up and lets the person start again. A provider's own
 * session runs out long before this. It is the net under a provider
 * that never answers.
 */
export const CHECK_DEADLINE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Whether an application sent at `submittedAt` has passed the deadline
 * at `now`. Never one that was not sent.
 */
export function isPastCheckDeadline(
  submittedAt: Date | null,
  now: Date
): boolean {
  return (
    submittedAt !== null &&
    now.getTime() - submittedAt.getTime() >= CHECK_DEADLINE_MS
  )
}

/**
 * How long to wait before asking the provider again, after `attempt`
 * tries in the current step. Often at first, while someone is likely
 * watching, then less often.
 */
export function nextCheckDelayMs(attempt: number): number {
  if (attempt < 20) return 3_000
  if (attempt < 40) return 15_000
  return 60_000
}
