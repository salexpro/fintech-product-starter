import type { Permission } from '../authz/permissions'
import {
  DEMO_JOURNEY_CODES,
  otherTourMessage,
  type JourneyCheck,
} from '../demo/journeys'
import {
  firstRefusal,
  gateOf,
  needsAnotherPerson,
  needsPermission,
  needsSameTour,
  needsState,
  type Gate,
  type GateAnswer,
} from '../ops/gate'
import type { Recipient, WalletHolder } from './details'
import type {
  TravelRuleDeclineReason,
  TravelRuleMethod,
  TravelRuleReviewReason,
  TravelRuleState,
} from './record'

/**
 * What a member of staff may do with a Travel Rule record that waits
 * for a person, and why not. The server asks it before it acts and the
 * ops screen shows each button with its answer (src/domain/ops/gate.ts).
 */

/** The permission that lets a person decide a record, and read its names. */
export const TRAVEL_RULE_DECIDE_PERMISSION =
  'ops:travel-rule:decide' satisfies Permission

export const TRAVEL_RULE_ACTIONS = ['approve', 'reject', 'ask_again'] as const
export type TravelRuleAction = (typeof TRAVEL_RULE_ACTIONS)[number]

/** The codes the API answers with when a record refuses an action. */
export const TRAVEL_RULE_ERROR_CODES = {
  /** The record does not wait for a person. */
  not_in_review: 'TRAVEL_RULE_NOT_IN_REVIEW',
  /** No approval would be true of it: see approveNotesFor. */
  cannot_approve: 'TRAVEL_RULE_CANNOT_APPROVE',
  /** Asking again would give the same answer. */
  nothing_to_ask: 'TRAVEL_RULE_NOTHING_TO_ASK',
  /** The record is about the caller's own customer account. */
  own_customer: 'TRAVEL_RULE_OWN_CUSTOMER',
} as const

export const TRAVEL_RULE_GATE_REASONS = [
  TRAVEL_RULE_ERROR_CODES.not_in_review,
  TRAVEL_RULE_ERROR_CODES.cannot_approve,
  TRAVEL_RULE_ERROR_CODES.nothing_to_ask,
  'TRAVEL_RULE_DECIDE_NOT_PERMITTED',
  TRAVEL_RULE_ERROR_CODES.own_customer,
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type TravelRuleGateReason = (typeof TRAVEL_RULE_GATE_REASONS)[number]

export type TravelRuleActionAnswer = GateAnswer<TravelRuleGateReason>
export type TravelRuleActionGate = Gate<TravelRuleAction, TravelRuleGateReason>

/** The sentence for each reason. An approval says more (cannotApproveMessage). */
export const TRAVEL_RULE_GATE_MESSAGES: Record<
  Exclude<TravelRuleGateReason, 'TRAVEL_RULE_CANNOT_APPROVE'>,
  string
> = {
  TRAVEL_RULE_NOT_IN_REVIEW: 'Only a record in review can be decided.',
  TRAVEL_RULE_NOTHING_TO_ASK: 'Asking again would give the same answer.',
  TRAVEL_RULE_DECIDE_NOT_PERMITTED:
    'Your role can look at Travel Rule records but cannot decide them.',
  TRAVEL_RULE_OWN_CUSTOMER:
    'This record is about your own account. Someone else in ops has to decide it.',
  DEMO_OTHER_TOUR: otherTourMessage('Riley'),
}

/** The part of a record its gate and its notes look at. */
export interface TravelRuleGateRecord {
  state: TravelRuleState
  heldBy: WalletHolder
  providerId: string | null
  recipient: Recipient
  /** Why it waits, while it is in review. */
  reviewReason: TravelRuleReviewReason | null
  /** What the vendor said of the address. Null until it was asked. */
  controlShown: boolean | null
  assessedHolderId: string | null
}

/**
 * Whether another try could end otherwise. It could not for a wallet of
 * another person, for a provider with no entry on the list, or for a
 * customer with no name, whose name the record copied when it was made.
 */
export function canAskAgain(record: TravelRuleGateRecord): boolean {
  switch (record.reviewReason) {
    case 'THIRD_PERSON_WALLET':
    case 'ORIGINATOR_NAME_MISSING':
      return false
    case 'PROVIDER_NOT_REACHABLE':
      return record.providerId !== null
    default:
      return true
  }
}

export function travelRuleActionGate(input: {
  record: TravelRuleGateRecord
  permissions: readonly Permission[]
  actorId: string
  customerUserId: string
  journey?: JourneyCheck
}): TravelRuleActionGate {
  const { record } = input
  const message = (reason: keyof typeof TRAVEL_RULE_GATE_MESSAGES) =>
    TRAVEL_RULE_GATE_MESSAGES[reason]
  return gateOf(TRAVEL_RULE_ACTIONS, (action) =>
    firstRefusal<TravelRuleGateReason>([
      needsState(
        { state: record.state, accepted: ['in_review'] },
        'TRAVEL_RULE_NOT_IN_REVIEW',
        message('TRAVEL_RULE_NOT_IN_REVIEW')
      ),
      {
        passes: action !== 'approve' || approveNotesFor(record).length > 0,
        reason: 'TRAVEL_RULE_CANNOT_APPROVE',
        message: cannotApproveMessage(record),
      },
      {
        passes: action !== 'ask_again' || canAskAgain(record),
        reason: 'TRAVEL_RULE_NOTHING_TO_ASK',
        message: message('TRAVEL_RULE_NOTHING_TO_ASK'),
      },
      needsPermission(
        {
          permissions: input.permissions,
          permission: TRAVEL_RULE_DECIDE_PERMISSION,
        },
        'TRAVEL_RULE_DECIDE_NOT_PERMITTED',
        message('TRAVEL_RULE_DECIDE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'TRAVEL_RULE_OWN_CUSTOMER',
        message('TRAVEL_RULE_OWN_CUSTOMER')
      ),
      needsSameTour(input.journey, 'Riley'),
    ])
  )
}

/**
 * How a person met the duty before they approve, from a fixed list.
 * There is no note for sending without it.
 */
export const TRAVEL_RULE_APPROVE_NOTES = [
  'DATA_SENT_ANOTHER_WAY',
  'CONTROL_CONFIRMED',
  'RECIPIENT_VERIFIED',
] as const
export type TravelRuleApproveNote = (typeof TRAVEL_RULE_APPROVE_NOTES)[number]

/** Why a person rejected a record, from a fixed list. */
export const TRAVEL_RULE_REJECT_NOTES = [
  'DETAILS_NOT_CONFIRMED',
  'PROVIDER_CANNOT_RECEIVE',
  'CUSTOMER_REQUEST',
] as const
export type TravelRuleRejectNote = (typeof TRAVEL_RULE_REJECT_NOTES)[number]

export const TRAVEL_RULE_NOTE_LABELS: Record<
  TravelRuleApproveNote | TravelRuleRejectNote,
  string
> = {
  DATA_SENT_ANOTHER_WAY: 'The provider got the details another way',
  CONTROL_CONFIRMED: 'The customer showed they control the wallet',
  RECIPIENT_VERIFIED: 'The recipient was verified',
  DETAILS_NOT_CONFIRMED: 'The details could not be confirmed',
  PROVIDER_CANNOT_RECEIVE: 'The provider cannot take the details',
  CUSTOMER_REQUEST: 'The customer asked',
}

/**
 * The approval notes that are true of a record, by why it waits. None
 * means that it cannot be approved:
 *
 * - The customer has no name, so there is nothing to give or to keep.
 * - Nothing was looked up yet: the customer could not be paid, or the
 *   vendor failed before it said anything of the address.
 * - The vendor failed after it said that the address belongs to someone
 *   else, or for a wallet that no provider holds. The rules have not
 *   judged the send, so asking again comes first.
 *
 * Where the address belongs to another provider than was said, only that
 * provider's having the details fits. Control of a wallet that a
 * provider holds cannot be shown.
 */
export function approveNotesFor(
  record: TravelRuleGateRecord
): readonly TravelRuleApproveNote[] {
  if (record.controlShown === null) return []
  switch (record.reviewReason) {
    case 'HOLDER_MISMATCH':
    case 'PROVIDER_NOT_REACHABLE':
      return ['DATA_SENT_ANOTHER_WAY']
    case 'CONTROL_NOT_SHOWN':
      return ['CONTROL_CONFIRMED']
    case 'THIRD_PERSON_WALLET':
      return ['RECIPIENT_VERIFIED']
    case 'EXCHANGE_UNAVAILABLE':
    case 'EXCHANGE_FAILED':
    case 'NO_ANSWER':
      return record.heldBy === 'provider' &&
        (record.assessedHolderId === null ||
          record.assessedHolderId === record.providerId)
        ? ['DATA_SENT_ANOTHER_WAY']
        : []
    default:
      return []
  }
}

/** Why a record cannot be approved, and what a person can do instead. */
function cannotApproveMessage(record: TravelRuleGateRecord): string {
  switch (record.reviewReason) {
    case 'ORIGINATOR_NAME_MISSING':
      return 'It cannot be approved: there is no name to give a provider or to keep. Reject it. Once the customer has a name on record, they can send again.'
    case 'CUSTOMER_NOT_PAYABLE':
      return 'It cannot be approved: nothing was checked, since the customer could not be paid. Ask again once they can be, or reject it.'
    default:
      return 'It cannot be approved: the address was not judged yet. Ask again, or reject it.'
  }
}

/** Why a record waits, in words for ops. */
export const TRAVEL_RULE_REVIEW_COPY: Record<
  TravelRuleReviewReason,
  { label: string; meaning: string }
> = {
  HOLDER_MISMATCH: {
    label: 'The address belongs to someone else',
    meaning:
      'The address check found another holder than the customer named. Ask the customer who holds the wallet before you decide.',
  },
  PROVIDER_NOT_REACHABLE: {
    label: 'The provider is not on the list',
    meaning:
      'The app cannot send the details to this provider. Send them another way, or reject the transfer.',
  },
  CONTROL_NOT_SHOWN: {
    label: 'Control of the wallet is not shown',
    meaning:
      'The customer says the wallet is their own, and nothing shows it. Get proof, or ask again once there is some.',
  },
  THIRD_PERSON_WALLET: {
    label: 'Who holds the wallet is not verified',
    meaning:
      'The customer sends to a wallet that another person holds. Verify who that is before you approve.',
  },
  ORIGINATOR_NAME_MISSING: {
    label: 'The customer has no name on record',
    meaning:
      'There is no name to give a provider or to keep, so the send cannot go. The customer needs a name on record first, and then sends again.',
  },
  CUSTOMER_NOT_PAYABLE: {
    label: 'The customer could not be paid',
    meaning:
      'When the details were due, the account was frozen or had been since the customer asked, or the customer role was gone. Nothing was sent about them. Ask again once they can be paid. The payout may then stop for a decision of its own.',
  },
  EXCHANGE_UNAVAILABLE: {
    label: 'The exchange stayed down',
    meaning:
      'Every try to reach the provider failed. The details may have arrived all the same. Ask again: the message goes out once.',
  },
  EXCHANGE_FAILED: {
    label: 'The exchange was refused',
    meaning:
      'The vendor refused the message, or could not read its own answer. Ask again, or send the details another way.',
  },
  NO_ANSWER: {
    label: 'The provider did not answer',
    meaning:
      'The provider has the details and did not answer in time. Ask again, and it is asked about the same message.',
  },
}

export const TRAVEL_RULE_DECLINE_LABELS: Record<
  TravelRuleDeclineReason,
  string
> = {
  RECIPIENT_NOT_MATCHED: 'The provider has no such customer at this address',
  PROVIDER_DECLINED: 'The provider declined',
}

export const TRAVEL_RULE_METHOD_LABELS: Record<TravelRuleMethod, string> = {
  hold_only: 'The details are kept here, and nothing more is asked',
  exchanged: 'The provider took the details and accepted',
  control_shown: 'The customer was shown to control the wallet',
  approved: 'A person approved it',
}

export const TRAVEL_RULE_STATE_LABELS: Record<TravelRuleState, string> = {
  recorded: 'Recorded',
  sent: 'Waiting for the provider',
  in_review: 'In review',
  satisfied: 'Satisfied',
  declined: 'Declined',
  cancelled: 'Cancelled',
}
