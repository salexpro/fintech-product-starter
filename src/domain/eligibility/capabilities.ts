import {
  CUSTOMER_ERROR_CODES,
  isVerified,
  type CustomerFacts,
} from '../customers/customer'

/**
 * Eligibility: what a customer may do right now, worked out from a few
 * facts about them. One pure function, so the interface, the API and
 * the guard in front of every write give the same answer.
 *
 * It is about the person and their account, not about one request. A
 * limit, a balance that is too low or a market that is closed is the
 * business of the flow itself.
 */
export const ACTIONS = [
  /** Bring money in from a bank. */
  'deposit',
  /** Send money out, to a bank or to an address. */
  'withdraw',
  /** Buy and sell shares. */
  'trade',
  /** Swap dollars and the stablecoin. */
  'convert',
] as const
export type Action = (typeof ACTIONS)[number]

export function isAction(value: unknown): value is Action {
  return (
    typeof value === 'string' && (ACTIONS as readonly string[]).includes(value)
  )
}

/**
 * Why an action is not allowed, as stable codes. The API answers with
 * the same code when it refuses the write, and the interface maps it
 * to a sentence with INELIGIBLE_REASON_COPY.
 *
 * The order is the order the rules are checked in: when several apply,
 * the person is told the first.
 */
export const INELIGIBLE_REASONS = [
  /** The signed-in user has no customer record, as with staff. */
  CUSTOMER_ERROR_CODES.required,
  /** The account is closed. Nothing can change that from here. */
  'ACCOUNT_CLOSED',
  /** Staff or a rule holds the account. The customer can look, not act. */
  'ACCOUNT_RESTRICTED',
  /** The checks of the person, or of the business, have not passed yet. */
  'IDENTITY_NOT_VERIFIED',
  /** The application was declined for good. Only support can help. */
  'IDENTITY_DECLINED',
  /** Sending money out needs a second factor, and there is none set up. */
  'SECOND_FACTOR_REQUIRED',
] as const
export type IneligibleReason = (typeof INELIGIBLE_REASONS)[number]

export function isIneligibleReason(value: unknown): value is IneligibleReason {
  return (
    typeof value === 'string' &&
    (INELIGIBLE_REASONS as readonly string[]).includes(value)
  )
}

/** Whether one action is open, and if not, why. */
export type Capability =
  { allowed: true } | { allowed: false; reason: IneligibleReason }

export type Capabilities = Record<Action, Capability>

/** What the rules look at. */
export interface EligibilityFacts {
  /** The customer record of the user, or null for a user without one. */
  customer: CustomerFacts | null
  /** Whether the user has a second factor set up. */
  secondFactor: boolean
  /**
   * Whether the latest identity application was declined for good, so
   * that no new one is taken. Leave it out when it was not.
   */
  identityDeclined?: boolean
}

const refuse = (reason: IneligibleReason): Capability => ({
  allowed: false,
  reason,
})

/**
 * Whether one action is open to someone with these facts.
 *
 * The rules, first match wins:
 *
 * 1. No customer record: nothing.
 * 2. A closed account: nothing.
 * 3. A restricted account: nothing.
 * 4. Identity not verified: nothing. A new customer can look around
 *    and cannot move money. One declined for good is told so, and
 *    pointed to support, instead of being asked to verify.
 * 5. Withdrawing needs a second factor set up. Every withdrawal asks
 *    for a fresh code (step-up), and someone without a factor could
 *    never give one, so they are told here instead of at the last step.
 */
export function capabilityFor(
  action: Action,
  facts: EligibilityFacts
): Capability {
  const { customer } = facts
  if (customer === null) return refuse(CUSTOMER_ERROR_CODES.required)
  if (customer.status === 'closed') return refuse('ACCOUNT_CLOSED')
  if (customer.status === 'restricted') return refuse('ACCOUNT_RESTRICTED')
  if (!isVerified(customer)) {
    return refuse(
      facts.identityDeclined ? 'IDENTITY_DECLINED' : 'IDENTITY_NOT_VERIFIED'
    )
  }
  if (action === 'withdraw' && !facts.secondFactor) {
    return refuse('SECOND_FACTOR_REQUIRED')
  }
  return { allowed: true }
}

/** Every action, with whether it is open and why not. */
export function capabilitiesFor(facts: EligibilityFacts): Capabilities {
  return Object.fromEntries(
    ACTIONS.map((action) => [action, capabilityFor(action, facts)])
  ) as Capabilities
}

/**
 * What to tell the person, for each reason. One short sentence that
 * says what stands in the way and, where they can do something about
 * it, what.
 */
export const INELIGIBLE_REASON_COPY: Record<IneligibleReason, string> = {
  CUSTOMER_REQUIRED:
    'This is for customers, and your sign-in has no access to a customer account.',
  ACCOUNT_CLOSED: 'This account is closed.',
  // Never why. It may be a case, and telling can be an offence
  ACCOUNT_RESTRICTED:
    'Your account is paused. You can see everything and move nothing. Contact support.',
  IDENTITY_NOT_VERIFIED:
    'Finish verification first. Until then you cannot move money.',
  IDENTITY_DECLINED:
    'We could not verify you and cannot take a new application. Contact support.',
  SECOND_FACTOR_REQUIRED:
    'Set up an authenticator app first. Sending money out needs a code from it.',
}

/** The same reasons in a few words about the customer, for staff. */
export const INELIGIBLE_REASON_STAFF_COPY: Record<IneligibleReason, string> = {
  CUSTOMER_REQUIRED: 'The customer role was taken away',
  ACCOUNT_CLOSED: 'The account is closed',
  ACCOUNT_RESTRICTED: 'The account is frozen',
  IDENTITY_NOT_VERIFIED: 'Not verified yet',
  IDENTITY_DECLINED: 'Declined, and no new application is taken',
  SECOND_FACTOR_REQUIRED: 'No authenticator app is set up',
}
