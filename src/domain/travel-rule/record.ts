import { defineStateMachine } from '../shared/state-machine'
import type { Recipient, WalletHolder } from './details'

/**
 * The Travel Rule record of one send of ACUSD to an outside address:
 * what is known about the wallet and who receives there, and whether
 * the app has done what it has to do before the money leaves. A send is
 * handed to the custodian only once its record is `satisfied`.
 *
 * This folder holds the rules as pure TypeScript. The code that writes
 * rows and calls the provider is in src/server/travel-rule. See
 * docs/flows/travel-rule.md.
 */

/** The name the transitions log knows a record by. Its id is the transfer's. */
export const TRAVEL_RULE_AGGREGATE = 'travel_rule_record'

export const TRAVEL_RULE_STATES = [
  /** Written with the send. Nothing has been checked or sent yet. */
  'recorded',
  /** The provider on the other side has the details, and has not answered. */
  'sent',
  /** A person has to look. */
  'in_review',
  /** Done: the send may go out. */
  'satisfied',
  /** The provider, or a person, said no. The send ends. */
  'declined',
  /** The send ended before this did. */
  'cancelled',
] as const
export type TravelRuleState = (typeof TRAVEL_RULE_STATES)[number]

export const travelRuleMachine = defineStateMachine({
  name: 'travel rule record',
  states: TRAVEL_RULE_STATES,
  initial: 'recorded',
  transitions: {
    recorded: ['sent', 'satisfied', 'in_review', 'declined', 'cancelled'],
    sent: ['satisfied', 'declined', 'in_review', 'cancelled'],
    // Back to `recorded` or `sent` when a person asks again
    in_review: ['recorded', 'sent', 'satisfied', 'declined', 'cancelled'],
  },
  terminal: ['satisfied', 'declined', 'cancelled'],
})

/** The states a record is still open in. */
export const OPEN_TRAVEL_RULE_STATES = [
  'recorded',
  'sent',
  'in_review',
] as const satisfies readonly TravelRuleState[]

/** How a satisfied record was satisfied. */
export const TRAVEL_RULE_METHODS = [
  /** The details are held here. No more is asked below the threshold. */
  'hold_only',
  /** The provider on the other side took the details and accepted. */
  'exchanged',
  /** The customer was shown to control their own wallet. */
  'control_shown',
  /** A person approved it, with a note on how it was met. */
  'approved',
] as const
export type TravelRuleMethod = (typeof TRAVEL_RULE_METHODS)[number]

/** Why a record waits for a person. */
export const TRAVEL_RULE_REVIEW_REASONS = [
  /** The address belongs to someone else than the customer said. */
  'HOLDER_MISMATCH',
  /** The provider is not one the vendor can reach. */
  'PROVIDER_NOT_REACHABLE',
  /** Nothing shows that the customer controls their own wallet. */
  'CONTROL_NOT_SHOWN',
  /** The wallet belongs to another person. */
  'THIRD_PERSON_WALLET',
  /** The customer has no name on record to send. */
  'ORIGINATOR_NAME_MISSING',
  /** The customer could not be paid, so nothing was sent about them. */
  'CUSTOMER_NOT_PAYABLE',
  /** The vendor stayed down for every try. */
  'EXCHANGE_UNAVAILABLE',
  /** The vendor refused the exchange for good. */
  'EXCHANGE_FAILED',
  /** The provider did not answer in time. */
  'NO_ANSWER',
] as const
export type TravelRuleReviewReason = (typeof TRAVEL_RULE_REVIEW_REASONS)[number]

/** Why a record was declined. */
export const TRAVEL_RULE_DECLINE_REASONS = [
  /** The provider has no such customer at this address. */
  'RECIPIENT_NOT_MATCHED',
  /** The provider said no for any other reason. */
  'PROVIDER_DECLINED',
] as const
export type TravelRuleDeclineReason =
  (typeof TRAVEL_RULE_DECLINE_REASONS)[number]

/** What is known about the wallet, from the customer's answers. */
export interface TravelRuleFacts {
  heldBy: WalletHolder
  /** Null for a provider that is not on the list. */
  providerId: string | null
  recipient: Recipient
}

/** What the vendor says about the address. */
export interface AddressAssessment {
  /** The provider the address belongs to, or null when it is not known. */
  holderId: string | null
  /** Whether the customer was shown to control the address. */
  controlShown: boolean
}

/** The amounts from which more is asked, in minor units of ACUSD. */
export interface TravelRuleThresholds {
  /** Details are exchanged with a provider at or above this. */
  exchangeFrom: bigint
  /** Control of a self-hosted wallet is assessed at or above this. */
  controlFrom: bigint
}

export type TravelRuleDecision =
  | { outcome: 'satisfied'; method: 'hold_only' | 'control_shown' }
  | { outcome: 'exchange'; providerId: string }
  | { outcome: 'review'; reason: TravelRuleReviewReason }

const review = (reason: TravelRuleReviewReason): TravelRuleDecision => ({
  outcome: 'review',
  reason,
})
const HOLD_ONLY: TravelRuleDecision = {
  outcome: 'satisfied',
  method: 'hold_only',
}

/**
 * What a send needs before it may go out. `listed` holds the ids of the
 * providers the vendor can reach now.
 *
 * What the vendor knows of the address comes first, whatever the
 * amount: when it belongs to someone else than the customer said, the
 * rest of what they said cannot be relied on.
 */
export function decideTravelRule(input: {
  facts: TravelRuleFacts
  amount: bigint
  thresholds: TravelRuleThresholds
  assessment: AddressAssessment
  listed: readonly string[]
}): TravelRuleDecision {
  const { facts, amount, thresholds, assessment, listed } = input
  if (
    assessment.holderId !== null &&
    assessment.holderId !== facts.providerId
  ) {
    return review('HOLDER_MISMATCH')
  }
  if (facts.heldBy === 'provider') {
    if (amount < thresholds.exchangeFrom) return HOLD_ONLY
    return facts.providerId !== null && listed.includes(facts.providerId)
      ? { outcome: 'exchange', providerId: facts.providerId }
      : review('PROVIDER_NOT_REACHABLE')
  }
  if (amount < thresholds.controlFrom) return HOLD_ONLY
  if (facts.recipient === 'other') return review('THIRD_PERSON_WALLET')
  return assessment.controlShown
    ? { outcome: 'satisfied', method: 'control_shown' }
    : review('CONTROL_NOT_SHOWN')
}

/** The waits between two questions about an exchange, in seconds. */
const QUICK_CHECK_SECONDS = 5
const QUICK_CHECKS = 6
const LONGEST_CHECK_SECONDS = 15 * 60

/**
 * Seconds until the provider is asked again, after `checks` questions:
 * quick at first, for the person who is watching, then twice as long
 * each time, up to a quarter of an hour.
 */
export function exchangeCheckDelaySeconds(checks: number): number {
  const doublings = Math.min(Math.max(0, checks - QUICK_CHECKS + 1), 20)
  return Math.min(QUICK_CHECK_SECONDS * 2 ** doublings, LONGEST_CHECK_SECONDS)
}
