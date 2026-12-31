import { defineStateMachine } from '../shared/state-machine'
import { checkAddress, checksumAddress } from '../transfers/destinations'
import type { ScreeningResolution } from './screening'

/**
 * A screening hold: a movement of money that a check flagged, waiting
 * for a person in ops to release it or reject it.
 *
 * A hold is opened by the check behind `screen` and decided once, by a
 * person. It never changes after that. What ops needs to see about the
 * movement is copied onto the hold when it is opened, so the holds
 * module reads no table of the flow it holds.
 */
export const HOLD_STATES = [
  /** Waiting for a person. The movement is parked. */
  'open',
  /** A person let the movement go ahead. */
  'released',
  /** A person refused the movement. The flow undoes what it set aside. */
  'rejected',
] as const
export type HoldState = (typeof HOLD_STATES)[number]

export const holdMachine = defineStateMachine({
  name: 'screening_hold',
  states: HOLD_STATES,
  initial: 'open',
  transitions: { open: ['released', 'rejected'] },
  terminal: ['released', 'rejected'],
})

/** What a hold is called in the transitions log and the audit log. */
export const HOLD_AGGREGATE = 'screening_hold'

/** What a person can do with an open hold. */
export const HOLD_ACTIONS = ['release', 'reject'] as const
export type HoldAction = (typeof HOLD_ACTIONS)[number]

/** The state each action leaves the hold in, and the event it sends the flow. */
export const HOLD_ACTION_RESOLUTIONS = {
  release: 'released',
  reject: 'rejected',
} as const satisfies Record<HoldAction, ScreeningResolution & HoldState>

/**
 * Why a hold was opened, as stable codes. The code is stored on the
 * hold, is the `reason` of the decision `screen` returns, and is the
 * reason of the first row in the transitions log.
 *
 * These are for ops. A customer is never told which one applies: see
 * holdCustomerCopy.
 */
export const HOLD_REASONS = [
  /** A house rule: the amount is over the review limit of its asset. */
  'SCREENING_AMOUNT_LIMIT',
  /** The provider knows the counterparty from a watch list. */
  'SCREENING_COUNTERPARTY_WATCHED',
  /** The provider wants a person to look, for a reason of its own. */
  'SCREENING_PROVIDER_REVIEW',
  /**
   * The provider could not screen the movement and said that asking
   * again will not help. A person decides in its place.
   */
  'SCREENING_CHECK_FAILED',
] as const
export type HoldReason = (typeof HOLD_REASONS)[number]

export function isHoldReason(value: unknown): value is HoldReason {
  return (
    typeof value === 'string' &&
    (HOLD_REASONS as readonly string[]).includes(value)
  )
}

/** The reasons a provider can give for a review. The rest are the app's own. */
export const PROVIDER_REVIEW_REASONS = [
  'SCREENING_COUNTERPARTY_WATCHED',
  'SCREENING_PROVIDER_REVIEW',
] as const satisfies readonly HoldReason[]
export type ProviderReviewReason = (typeof PROVIDER_REVIEW_REASONS)[number]

/**
 * Why a person decided a hold as they did, from a list for each
 * decision. Letting money go asks as much of a person as refusing it. A
 * note is a code and never free text: it is stored in tables that cannot
 * be edited, and a sentence typed in a hurry would bring personal data
 * with it. No code is in both lists, so a note says which decision it is
 * for.
 */
export const HOLD_RELEASE_NOTES = [
  'FALSE_MATCH',
  'KNOWN_COUNTERPARTY',
  'CHECKED_WITH_CUSTOMER',
  'FITS_CUSTOMER',
  'CHECKED_BY_HAND',
] as const
export type HoldReleaseNote = (typeof HOLD_RELEASE_NOTES)[number]

export const HOLD_REJECT_NOTES = [
  'SUSPECTED_FRAUD',
  'COUNTERPARTY_NOT_VERIFIED',
  'CUSTOMER_REQUEST',
  'OUTSIDE_POLICY',
] as const
export type HoldRejectNote = (typeof HOLD_REJECT_NOTES)[number]

/**
 * Notes of rejections made before, which nobody can choose any more. A
 * rejection gives the money back, and the money of a confirmed match may
 * have to stay where it is (OFAC FAQ 36, 31 CFR 501.603).
 */
export const HOLD_PAST_REJECT_NOTES = ['CONFIRMED_MATCH'] as const
export type HoldPastRejectNote = (typeof HOLD_PAST_REJECT_NOTES)[number]

export type HoldNote = HoldReleaseNote | HoldRejectNote | HoldPastRejectNote

/** What each note means, for the list a reviewer picks from. */
export const HOLD_RELEASE_NOTE_LABELS: Record<HoldReleaseNote, string> = {
  FALSE_MATCH: 'False match',
  KNOWN_COUNTERPARTY: 'Known counterparty',
  CHECKED_WITH_CUSTOMER: 'Checked with the customer',
  FITS_CUSTOMER: 'Fits what is known about the customer',
  CHECKED_BY_HAND: 'Checked by hand, without the provider',
}

export const HOLD_REJECT_NOTE_LABELS: Record<HoldRejectNote, string> = {
  SUSPECTED_FRAUD: 'Suspected fraud',
  COUNTERPARTY_NOT_VERIFIED: 'The counterparty could not be verified',
  CUSTOMER_REQUEST: 'The customer asked to cancel',
  OUTSIDE_POLICY: 'Outside what the policy allows',
}

/** The words of any note, for what shows a decision that was made. */
export const HOLD_NOTE_LABELS: Record<HoldNote, string> = {
  ...HOLD_RELEASE_NOTE_LABELS,
  ...HOLD_REJECT_NOTE_LABELS,
  CONFIRMED_MATCH: 'The check was right: a confirmed match',
}

/** The notes each decision takes. */
export const HOLD_ACTION_NOTES = {
  release: HOLD_RELEASE_NOTES,
  reject: HOLD_REJECT_NOTES,
} as const satisfies Record<HoldAction, readonly HoldNote[]>

/** Whether a note is one the decision takes. */
export function isHoldNoteFor(action: HoldAction, value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (HOLD_ACTION_NOTES[action] as readonly string[]).includes(value)
  )
}

/**
 * The codes the API answers with when a hold itself refuses a decision.
 * A copy of the hold that is out of date is not one of them: that is
 * STALE_RECORD, the same for every record (see docs/api.md).
 */
export const HOLD_ERROR_CODES = {
  /** The hold was already released or rejected. A hold is decided once. */
  decided: 'HOLD_DECIDED',
  /** The hold is on the caller's own customer account. */
  own_customer: 'HOLD_OWN_CUSTOMER',
} as const
export type HoldErrorCode =
  (typeof HOLD_ERROR_CODES)[keyof typeof HOLD_ERROR_CODES]

/**
 * What ops is shown of the other side of a movement: enough to
 * recognise it, never all of it. The last four characters stay, and an
 * address also keeps how it starts.
 *
 * The whole reference stays with the flow that owns it. A hold keeps
 * only this.
 */
export function maskCounterpartyReference(reference: string): string {
  const text = checkAddress(reference).ok
    ? checksumAddress(reference)
    : reference.trim()
  if (text.length <= 4) return '****'
  const tail = text.slice(-4)
  // Long enough to be an address: its first characters help tell two
  // of them apart, and six of them give nothing away
  if (text.length >= 20) return `${text.slice(0, 6)}...${tail}`
  return `****${tail}`
}
