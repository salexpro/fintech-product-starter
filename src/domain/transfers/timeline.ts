import type { TimelineDescription } from '../shared/timeline'
import { displayStateOf, type CustomerTransferState } from './display'
import { TRANSFER_REASONS } from './reasons'
import type { TransferState } from './states'
import type { TransferKind, TransferRail } from './transfer'

/**
 * The story of a transfer in words for the customer: what to show for
 * each move in the transitions log, and what to leave out.
 *
 * The log is written for staff. It holds reason codes, hold ids and
 * what a provider answered. So a move is shown only when this file has
 * words for it, and the words say nothing the customer should not
 * read. A state this file does not know is left out.
 */
export interface TransferMove {
  kind: TransferKind
  rail: TransferRail
  /** The state the transfer entered. */
  toState: string
  /** The reason code of the move, if any. */
  reason: string | null
}

/** The words for a move. describeTransferMove adds the state shown. */
type Words = Omit<TimelineDescription, 'state'>

const step = (title: string, description?: string): Words => ({
  title,
  ...(description ? { description } : {}),
  tone: 'done',
})

const stopped = (title: string, description?: string): Words => ({
  ...step(title, description),
  tone: 'failed',
})

// The same two words wherever a person is looking at a withdrawal
const IN_REVIEW = step('In review')

function describeDeposit(move: TransferMove): Words | null {
  switch (move.toState) {
    case 'created':
      return step('Deposit requested')
    case 'submitted':
      return step('Requested from your bank')
    case 'pending':
      return step('Your bank is moving the money')
    case 'settled':
      return step('Money arrived', 'It was added to your available balance.')
    case 'returned':
      return stopped('Sent back by your bank')
    case 'failed':
      return stopped('Deposit not completed')
    case 'parked':
      // Parked is the product's own business, with one exception: a
      // deposit the customer saw complete is now being looked at
      return move.reason === TRANSFER_REASONS.late_return_uncovered
        ? step('In review', 'Your bank took the deposit back.')
        : null
    default:
      return null
  }
}

function describeWithdrawal(move: TransferMove): Words | null {
  switch (move.toState) {
    case 'created':
      return step(
        'Withdrawal requested',
        'The amount is set aside in your balance.'
      )
    case 'held':
      return IN_REVIEW
    // Only a send to an address comes here. The words are the same
    // whether a provider or a person looks
    case 'exchanging':
      return step("Checking the recipient's details")
    case 'submitted':
      return step(
        move.rail === 'bank' ? 'Sent to the bank' : 'Sent to the network'
      )
    case 'settled':
      return step(move.rail === 'bank' ? 'Money sent' : 'Confirmed')
    case 'returned':
      return stopped(
        'Sent back by the receiving bank',
        'The money is in your available balance again.'
      )
    // One entry for both. A transfer a person refused after a hold
    // reads the same as one a provider failed.
    case 'rejected':
    case 'failed':
      return stopped(
        'Withdrawal not completed',
        'The money is in your available balance again.'
      )
    // `submitting` is a hand-over inside the product, and `parked` is
    // for staff. Neither is the customer's to read.
    default:
      return null
  }
}

/**
 * What to show for one move, or null to leave it out. The tone is
 * `done` for a step that went well and `failed` for one that ended the
 * transfer. toneOfLatestStep then marks the step the transfer is at.
 *
 * The state is the one the customer is shown for that step, as
 * displayStateOf works it out: a held withdrawal is `in_review`, a
 * refused one `failed`, never `held` or `rejected`.
 */
export function describeTransferMove(
  move: TransferMove
): TimelineDescription | null {
  // A person sent a parked transfer back to a step it had taken. The
  // step is on the timeline already, and parked was shown only for a
  // deposit the bank took back, which goes back to settled.
  if (move.reason === TRANSFER_REASONS.resumed) {
    return move.toState === 'settled'
      ? { state: 'completed', ...step('Settled by our team') }
      : null
  }
  const words =
    move.kind === 'deposit' ? describeDeposit(move) : describeWithdrawal(move)
  if (words === null) return null
  const state = displayStateOf({
    kind: move.kind,
    state: move.toState as TransferState,
    failureReason: move.reason,
  })
  return { state, ...words }
}

/**
 * The tone of the last step shown, given where the transfer stands.
 * While it is under way that step is the one in progress. While a
 * person is looking it waits for someone. Once the customer has their
 * answer the step keeps the tone it has.
 */
export function toneOfLatestStep(
  described: TimelineDescription,
  shown: CustomerTransferState
): TimelineDescription {
  if (described.tone !== 'done') return described
  if (shown === 'processing') return { ...described, tone: 'current' }
  if (shown === 'in_review' || shown === 'stopped') {
    return { ...described, tone: 'attention' }
  }
  return described
}
