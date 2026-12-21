import { displayStateOf, type DisplayFacts } from './display'
import { TRANSFER_REASONS } from './reasons'
import type { TransferKind, TransferRail } from './transfer'

/**
 * What a customer is told when a transfer did not go through, and what
 * they can do about it.
 *
 * The product stores a reason code for staff (reasons.ts). A customer
 * gets one of a few public codes instead, and the interface turns the
 * code into words with failureCopyFor. Two steps, so that a new
 * internal reason can never reach a customer by accident: a reason
 * this file does not know becomes the plainest code there is.
 */
export const TRANSFER_FAILURE_CODES = [
  /** The bank sent the transfer back. */
  'RETURNED',
  /**
   * The bank took a deposit back after it had arrived: the amount left
   * the customer's balance again.
   */
  'RETURNED_LATE',
  /** The provider looked at the transfer and said no. */
  'DECLINED',
  /**
   * The customer removed the address of a send before it went out, so
   * it was stopped. They did it themselves, so saying so gives nothing
   * away and explains what happened.
   */
  'ADDRESS_REMOVED',
  /**
   * The provider that holds the address does not know the recipient
   * under that name. The customer gave the name, so they can check it.
   */
  'RECIPIENT_NOT_CONFIRMED',
  /**
   * It did not happen, and there is nothing more to say. Used for a
   * transfer refused after a review, and for any reason not listed.
   */
  'NOT_COMPLETED',
] as const
export type TransferFailureCode = (typeof TRANSFER_FAILURE_CODES)[number]

/** Stored reasons that have words of their own for the customer. */
const PUBLIC_CODE_BY_REASON: Readonly<Record<string, TransferFailureCode>> = {
  PROVIDER_REJECTED: 'DECLINED',
  [TRANSFER_REASONS.destination_removed]: 'ADDRESS_REMOVED',
  [TRANSFER_REASONS.recipient_not_confirmed]: 'RECIPIENT_NOT_CONFIRMED',
}

/**
 * The code to send a customer for a transfer, or null when it has not
 * failed.
 *
 * A returned transfer is RETURNED, or RETURNED_LATE for a deposit the
 * customer saw arrive: what it did to their balance is not the same.
 * A failed one is DECLINED
 * when the provider said no, and NOT_COMPLETED otherwise. A transfer a
 * person refused after a hold is NOT_COMPLETED too, the same as a
 * failure nobody can explain, so the words do not give the review
 * away.
 */
export function failureCodeOf(facts: DisplayFacts): TransferFailureCode | null {
  const shown = displayStateOf(facts)
  if (shown === 'returned') {
    const late = facts.kind === 'deposit' && (facts.settledAt ?? null) !== null
    return late ? 'RETURNED_LATE' : 'RETURNED'
  }
  if (shown !== 'failed') return null
  if (facts.state === 'rejected') return 'NOT_COMPLETED'
  const reason = facts.failureReason ?? ''
  return Object.hasOwn(PUBLIC_CODE_BY_REASON, reason)
    ? PUBLIC_CODE_BY_REASON[reason]
    : 'NOT_COMPLETED'
}

/** What the customer can do next. */
export const FAILURE_ACTIONS = [
  /** Start the same kind of transfer again. */
  'try_again',
  /** Ask the people who can look at the account. */
  'contact_support',
] as const
export type FailureAction = (typeof FAILURE_ACTIONS)[number]

export interface FailureCopy {
  /** What happened, in a few words. */
  title: string
  /** What it means for their money, and what to do. */
  message: string
  action: FailureAction
}

/** The words on the control for each action. */
export const FAILURE_ACTION_LABELS: Record<
  FailureAction,
  Record<TransferKind, string>
> = {
  try_again: {
    deposit: 'Start a new deposit',
    withdrawal: 'Start a new withdrawal',
  },
  contact_support: {
    deposit: 'Contact support',
    withdrawal: 'Contact support',
  },
}

// A deposit that fails leaves the balance as it was. A withdrawal that
// fails gives back what it had set aside. Each message says so first,
// because that is the question a person has.
const NOTHING_ADDED = 'Nothing was added to your balance.'
const TAKEN_BACK = 'The amount was taken back out of your balance.'
const MONEY_BACK = 'The money is in your available balance again.'

const DEPOSIT_NOT_COMPLETED: FailureCopy = {
  title: 'This deposit could not be completed',
  message: `${NOTHING_ADDED} Contact support if you would like to know more.`,
  action: 'contact_support',
}

const WITHDRAWAL_NOT_COMPLETED: FailureCopy = {
  title: 'This withdrawal could not be completed',
  message: `${MONEY_BACK} Contact support if you would like to know more.`,
  action: 'contact_support',
}

const BANK_COPY: Record<
  TransferKind,
  Record<TransferFailureCode, FailureCopy>
> = {
  deposit: {
    RETURNED: {
      title: 'Your bank sent this deposit back',
      message: `${NOTHING_ADDED} Your bank can tell you why. You can start a new deposit when you are ready.`,
      action: 'try_again',
    },
    RETURNED_LATE: {
      title: 'Your bank took this deposit back',
      message: `${TAKEN_BACK} The money had arrived, and your bank then sent it back. Your bank can tell you why. You can start a new deposit when you are ready.`,
      action: 'try_again',
    },
    DECLINED: {
      title: 'The bank did not accept this deposit',
      message: `${NOTHING_ADDED} You can try again, or use another account.`,
      action: 'try_again',
    },
    NOT_COMPLETED: DEPOSIT_NOT_COMPLETED,
    // A deposit has no address. The codes are never sent for one.
    ADDRESS_REMOVED: DEPOSIT_NOT_COMPLETED,
    RECIPIENT_NOT_CONFIRMED: DEPOSIT_NOT_COMPLETED,
  },
  withdrawal: {
    RETURNED: {
      title: 'The receiving bank sent this withdrawal back',
      message: `${MONEY_BACK} Check the account with your bank, then start a new withdrawal.`,
      action: 'try_again',
    },
    // A withdrawal is not told this code: money that comes back is
    // money back, whenever it comes. It has words all the same.
    RETURNED_LATE: {
      title: 'The receiving bank sent this withdrawal back',
      message: `${MONEY_BACK} Check the account with your bank, then start a new withdrawal.`,
      action: 'try_again',
    },
    DECLINED: {
      title: 'The bank did not accept this withdrawal',
      message: `${MONEY_BACK} You can try again, or use another account.`,
      action: 'try_again',
    },
    NOT_COMPLETED: WITHDRAWAL_NOT_COMPLETED,
    // A bank withdrawal has no address. The codes are never sent for one.
    ADDRESS_REMOVED: WITHDRAWAL_NOT_COMPLETED,
    RECIPIENT_NOT_CONFIRMED: WITHDRAWAL_NOT_COMPLETED,
  },
}

// A send to an address outside the platform. No bank is involved, and
// a send that came back is rare, but each code still has its words.
const CHAIN_WITHDRAWAL_COPY: Record<TransferFailureCode, FailureCopy> = {
  RETURNED: {
    title: 'This send came back',
    message: `${MONEY_BACK} Check the address, then start a new withdrawal.`,
    action: 'try_again',
  },
  RETURNED_LATE: {
    title: 'This send came back',
    message: `${MONEY_BACK} Check the address, then start a new withdrawal.`,
    action: 'try_again',
  },
  DECLINED: {
    title: 'This send did not go through',
    message: `${MONEY_BACK} You can try again, or send to another address.`,
    action: 'try_again',
  },
  ADDRESS_REMOVED: {
    title: 'You removed the address of this send',
    message: `${MONEY_BACK} You removed the address this was going to before it went out, so nothing was sent.`,
    action: 'try_again',
  },
  RECIPIENT_NOT_CONFIRMED: {
    title: 'The recipient could not be confirmed',
    message: `${MONEY_BACK} The provider that holds this address could not match it to the recipient you named. Check the address and the name with them. To change either, remove the address and add it again.`,
    action: 'try_again',
  },
  NOT_COMPLETED: WITHDRAWAL_NOT_COMPLETED,
}

/**
 * The words for a failure. Every kind, rail and code has an entry, and
 * a test checks that none is missing. A deposit always comes by bank.
 */
export function failureCopyFor(failure: {
  kind: TransferKind
  rail: TransferRail
  code: TransferFailureCode
}): FailureCopy {
  if (failure.kind === 'withdrawal' && failure.rail === 'chain') {
    return CHAIN_WITHDRAWAL_COPY[failure.code]
  }
  return BANK_COPY[failure.kind][failure.code]
}
