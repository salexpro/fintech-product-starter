import { mayStartApplication } from '../onboarding/application'
import { defineStateMachine } from '../shared/state-machine'

/**
 * An application to have a business verified, and the states it moves
 * through. These are the product's own states, for the database, the
 * background work and staff. The customer is shown a shorter list
 * (status.ts).
 *
 * The outside check only reports. A member of staff decides every
 * application, also one whose checks are all clear, because who owns
 * and controls a business takes judgement.
 */
export const BUSINESS_APPLICATION_STATES = [
  /** The details are saved and have not been sent. */
  'draft',
  /** Sent. The checks with the provider are being opened. */
  'submitted',
  /** The provider is checking the company and the people. */
  'checking',
  /** The checks have reported. A member of staff decides. */
  'in_review',
  /** A reviewer asked for a change. The applicant changes it and sends again. */
  'needs_info',
  /** The end, and the business is verified. */
  'approved',
  /** The end. Whether a new application may follow is on the record. */
  'rejected',
  /** The end. It was not finished or not answered in time. */
  'expired',
] as const
export type BusinessApplicationState =
  (typeof BUSINESS_APPLICATION_STATES)[number]

export const businessApplicationMachine = defineStateMachine({
  name: 'kyb_application',
  states: BUSINESS_APPLICATION_STATES,
  initial: 'draft',
  transitions: {
    draft: ['submitted', 'expired'],
    // Expired from here means the provider could not open the checks
    submitted: ['checking', 'expired'],
    checking: ['in_review', 'expired'],
    in_review: ['approved', 'rejected', 'needs_info'],
    needs_info: ['submitted', 'expired'],
  },
  terminal: ['approved', 'rejected', 'expired'],
})

/** The name of the record in the outbox, the transitions log and the audit log. */
export const BUSINESS_APPLICATION_AGGREGATE = 'kyb_application'

/** The states of an application that is still going. At most one a customer. */
export const OPEN_BUSINESS_STATES = BUSINESS_APPLICATION_STATES.filter(
  (state) => !businessApplicationMachine.isTerminal(state)
)

/** The states in which the applicant can change the details. */
export const EDITABLE_BUSINESS_STATES: readonly BusinessApplicationState[] = [
  'draft',
  'needs_info',
]

/** The states that background work moves on without anyone acting. */
export const BACKGROUND_BUSINESS_STATES: readonly BusinessApplicationState[] = [
  'submitted',
  'checking',
]

export const isEditableBusinessApplication = (
  state: BusinessApplicationState
) => EDITABLE_BUSINESS_STATES.includes(state)
export const isBackgroundBusinessApplication = (
  state: BusinessApplicationState
) => BACKGROUND_BUSINESS_STATES.includes(state)

/** The part of an application the rules look at. */
export interface BusinessApplicationFacts {
  state: BusinessApplicationState
  /** After a rejection: whether a new application may follow. */
  retryAllowed: boolean
}

/**
 * Whether a customer whose latest application is this one may start a
 * new one: after an expiry, and after a rejection that allows it. The
 * rule is the one identity applications have.
 */
export function mayStartBusinessApplication(
  latest: BusinessApplicationFacts | null
): boolean {
  return mayStartApplication(latest)
}

/**
 * How long a draft, or a change a reviewer asked for, waits for the
 * applicant before the application is closed.
 */
export const UNTOUCHED_DEADLINE_MS = 30 * 24 * 60 * 60 * 1000

/** Reason codes the flow itself gives a move. */
export const BUSINESS_APPLICATION_REASONS = {
  /** The checks have reported, whatever they found. */
  checked: 'CHECKS_REPORTED',
  /** The provider gave no answer in time, and the flow stopped asking. */
  timed_out: 'CHECK_TIMED_OUT',
  /** Nobody touched it for thirty days while the applicant had the next step. */
  left_unfinished: 'LEFT_UNFINISHED',
} as const

/**
 * Why an application was closed, as the applicant is told: they left it,
 * or the checks could not be finished. The provider's part in the second
 * stays inside.
 */
export const EXPIRY_COPY = {
  left_unfinished: 'Nobody changed it for 30 days.',
  checks_not_finished: 'We could not finish the checks.',
} as const
export type ExpiryReason = keyof typeof EXPIRY_COPY
export const EXPIRY_REASONS = Object.keys(EXPIRY_COPY) as [
  ExpiryReason,
  ...ExpiryReason[],
]

/** What the applicant is told, from the reason code of the move. */
export const expiryReasonOf = (decisionReason: string | null): ExpiryReason =>
  decisionReason === BUSINESS_APPLICATION_REASONS.left_unfinished
    ? 'left_unfinished'
    : 'checks_not_finished'

/**
 * Why a reviewer rejects, as reason codes. Each says whether the
 * business may apply again, and whether the customer is told. The last
 * two are final and stay inside.
 */
export const KYB_REJECT_REASONS = {
  BUSINESS_NOT_CONFIRMED: {
    label: 'The business could not be confirmed',
    retryAllowed: true,
    shownToCustomer: true,
  },
  OWNERSHIP_UNCLEAR: {
    label: 'Who owns or controls it is not clear',
    retryAllowed: true,
    shownToCustomer: true,
  },
  APPLICANT_NOT_AUTHORISED: {
    label: 'The applicant may not act for the business',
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
export type KybRejectReason = keyof typeof KYB_REJECT_REASONS
export const KYB_REJECT_REASON_CODES = Object.keys(KYB_REJECT_REASONS) as [
  KybRejectReason,
  ...KybRejectReason[],
]

/** The reject reasons the customer may be told, and the words for each. */
export const CUSTOMER_KYB_REJECT_COPY = {
  BUSINESS_NOT_CONFIRMED: 'We could not confirm the business.',
  OWNERSHIP_UNCLEAR: 'It was not clear who owns or controls the business.',
  APPLICANT_NOT_AUTHORISED:
    'We could not confirm that you may act for the business.',
} as const satisfies Partial<Record<KybRejectReason, string>>
export type CustomerKybRejectReason = keyof typeof CUSTOMER_KYB_REJECT_COPY
export const CUSTOMER_KYB_REJECT_REASONS = Object.keys(
  CUSTOMER_KYB_REJECT_COPY
) as [CustomerKybRejectReason, ...CustomerKybRejectReason[]]

/** The reason a customer is told, or null for one that stays inside. */
export function customerKybRejectReason(
  reason: string | null
): CustomerKybRejectReason | null {
  return reason !== null && Object.hasOwn(CUSTOMER_KYB_REJECT_COPY, reason)
    ? (reason as CustomerKybRejectReason)
    : null
}

/**
 * What a reviewer can ask the applicant to change. Each points at a
 * part of the application and never at a person: the customer is not
 * told who was flagged, or that anyone was.
 */
export const KYB_CHANGE_REQUESTS = {
  CHECK_COMPANY: {
    label: 'The company details',
    toCustomer: 'Look again at the company you chose.',
  },
  CHECK_PEOPLE: {
    label: 'The people, their shares and roles',
    toCustomer:
      'Look again at the people you listed, and at their shares and roles.',
  },
  CHECK_AUTHORITY: {
    label: "The applicant's authority",
    toCustomer: 'Look again at how you may act for the business.',
  },
} as const satisfies Record<string, { label: string; toCustomer: string }>
export type KybChangeRequest = keyof typeof KYB_CHANGE_REQUESTS
export const KYB_CHANGE_REQUEST_CODES = Object.keys(KYB_CHANGE_REQUESTS) as [
  KybChangeRequest,
  ...KybChangeRequest[],
]

/** Why an application with something referred or flagged is approved. */
export const KYB_APPROVE_REASONS = {
  MATCH_RULED_OUT: 'The match is a different person or company',
  DETAILS_CONFIRMED: 'The details were confirmed another way',
  RISK_ACCEPTED: 'The risk was looked at and accepted',
} as const satisfies Record<string, string>
export type KybApproveReason = keyof typeof KYB_APPROVE_REASONS
export const KYB_APPROVE_REASON_CODES = Object.keys(KYB_APPROVE_REASONS) as [
  KybApproveReason,
  ...KybApproveReason[],
]
