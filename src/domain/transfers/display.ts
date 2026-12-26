import { TRANSFER_REASONS } from './reasons'
import type { DepositState, TransferState, WithdrawalState } from './states'
import type { TransferKind, TransferRail } from './transfer'

/**
 * What a customer is shown: a short fixed list, worked out from the
 * state the product keeps.
 *
 * The product's own states say more than a customer should read. A
 * retry lane, a parked transfer and the step between screening and the
 * payout are all "processing" to the person who is waiting. A hold is
 * "in review" and nothing more.
 */
export const TRANSFER_DISPLAY_STATES = [
  /** Under way. Nothing for the customer to do. */
  'processing',
  /** A person is looking at it. The reason is never shown. */
  'in_review',
  /** Done: the money arrived, or left. */
  'completed',
  /** The bank sent it back. */
  'returned',
  /** It did not happen. */
  'failed',
] as const
export type TransferDisplayState = (typeof TRANSFER_DISPLAY_STATES)[number]

const DEPOSIT_DISPLAY: Record<DepositState, TransferDisplayState> = {
  created: 'processing',
  submitted: 'processing',
  pending: 'processing',
  settled: 'completed',
  returned: 'returned',
  failed: 'failed',
  // The customer keeps seeing "processing" while a person looks
  parked: 'processing',
}

const WITHDRAWAL_DISPLAY: Record<WithdrawalState, TransferDisplayState> = {
  created: 'processing',
  held: 'in_review',
  // Also while a person looks at the Travel Rule record: the customer
  // is not told that one does
  exchanging: 'processing',
  submitting: 'processing',
  submitted: 'processing',
  settled: 'completed',
  // Told as a failure, in the same words as any other. See failure.ts.
  rejected: 'failed',
  failed: 'failed',
  returned: 'returned',
  parked: 'processing',
}

/** The part of a transfer the display state is worked out from. */
export interface DisplayFacts {
  kind: TransferKind
  state: TransferState
  /** The stored reason code, if any. */
  failureReason: string | null
  /** When it settled, kept after a return. Null or left out if it never did. */
  settledAt?: Date | null
}

/**
 * The state to show a customer.
 *
 * One case reads the reason as well as the state. A deposit that had
 * settled and was then parked, because the bank took it back after the
 * customer spent it, is no longer "processing": the customer saw it
 * complete. It is shown as in review, and a person gets in touch.
 */
export function displayStateOf(facts: DisplayFacts): TransferDisplayState {
  if (facts.kind === 'deposit') {
    if (
      facts.state === 'parked' &&
      facts.failureReason === TRANSFER_REASONS.late_return_uncovered
    ) {
      return 'in_review'
    }
    return DEPOSIT_DISPLAY[facts.state as DepositState]
  }
  return WITHDRAWAL_DISPLAY[facts.state as WithdrawalState]
}

const FINAL: readonly TransferDisplayState[] = [
  'completed',
  'returned',
  'failed',
]

/**
 * Whether the customer has their answer. The interface stops asking
 * for the status once this is true, and reads the balances again.
 */
export function isFinalDisplayState(state: TransferDisplayState): boolean {
  return FINAL.includes(state)
}

/** The word for each state, as a pill shows it. */
export const TRANSFER_DISPLAY_LABELS: Record<TransferDisplayState, string> = {
  processing: 'Processing',
  in_review: 'In review',
  completed: 'Completed',
  returned: 'Returned',
  failed: 'Failed',
}

/**
 * The one sentence for a transfer in review. It is the same whatever
 * the reason, on purpose. Telling a customer why a transfer is under
 * review can be an offence, so the words must not let them work it
 * out.
 */
export const IN_REVIEW_COPY =
  'We are looking at this transfer. You do not need to do anything now. We will contact you if we need something from you.'

/**
 * What to say under the state, for the states that are not a failure.
 * A returned or failed transfer gets its words from failure.ts.
 */
export function displayCopyFor(facts: {
  kind: TransferKind
  rail: TransferRail
  state: Exclude<TransferDisplayState, 'returned' | 'failed'>
}): string {
  const { kind, rail, state } = facts
  if (state === 'in_review') return IN_REVIEW_COPY
  if (kind === 'deposit') {
    return state === 'processing'
      ? 'Your bank is moving the money. You can spend it once it has arrived. This page updates by itself.'
      : 'The money arrived and is in your available balance.'
  }
  if (state === 'processing') {
    return 'The amount is set aside in your balance while we send it. This page updates by itself.'
  }
  return rail === 'bank'
    ? 'The money was sent to your bank account.'
    : 'The money was sent to your address.'
}
