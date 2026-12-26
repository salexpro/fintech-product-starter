import type { TransferState } from '../transfers/states'
import { defineStateMachine } from '../shared/state-machine'
import { RECON_GRACE_DAYS, type BankLineKind } from './statement'

/**
 * A break: a line or a journal whose other side is missing or wrong,
 * and that will not sort itself out by waiting.
 */
export const BREAK_TYPES = [
  /** The reference and kind of the line already have one. */
  'duplicate_at_bank',
  /** Both sides have it, for different amounts. */
  'amount_differs',
  /** No record of ours fits the line. */
  'unknown_at_bank',
  /** The line is about a record of ours the ledger has not booked. */
  'not_in_ledger',
  /** The ledger booked it and the bank has not. */
  'not_at_bank',
] as const
export type BreakType = (typeof BREAK_TYPES)[number]

/**
 * - `open`: waits for a person, or for the missing side.
 * - `cleared`: the missing side came and matched exactly. The app does
 *   this, and it is evidence.
 * - `resolved`: a person ended it, with a reason. Nothing is posted.
 */
export const BREAK_STATES = ['open', 'cleared', 'resolved'] as const
export type BreakState = (typeof BREAK_STATES)[number]

export const breakMachine = defineStateMachine({
  name: 'reconciliation break',
  states: BREAK_STATES,
  initial: 'open',
  // It stays open when more is learned about it, such as its amount here
  transitions: { open: ['open', 'cleared', 'resolved'] },
  terminal: ['cleared', 'resolved'],
})

/** Under which name its moves are in the transitions log. */
export const BREAK_AGGREGATE = 'recon_break'

/** Why a person ended a break, from a fixed list. Never free text. */
export const RESOLVE_REASONS = [
  /** Another line of the bank cancels this one out. */
  'OFFSET_AT_BANK',
  /** The bank kept a fee, and the platform bears it. */
  'BANK_FEE_ACCEPTED',
  /** The cause is known and lies outside this app. */
  'EXPLAINED_OUTSIDE',
] as const
export type ResolveReason = (typeof RESOLVE_REASONS)[number]

/** The reasons that can fit each type. */
const REASONS_BY_TYPE: Record<BreakType, readonly ResolveReason[]> = {
  duplicate_at_bank: ['OFFSET_AT_BANK', 'EXPLAINED_OUTSIDE'],
  amount_differs: ['BANK_FEE_ACCEPTED', 'EXPLAINED_OUTSIDE'],
  unknown_at_bank: ['OFFSET_AT_BANK', 'EXPLAINED_OUTSIDE'],
  not_in_ledger: ['EXPLAINED_OUTSIDE'],
  not_at_bank: ['EXPLAINED_OUTSIDE'],
}

/** What decides how a break can end, next to its state. */
export interface BreakFacts {
  type: BreakType
  /**
   * Whether the break holds both sides, and the bank ended up with less
   * than the ledger says.
   */
  bankShort: boolean
  /** Whether the transfer or the order it is about has ended for good. */
  recordEnded: boolean
  /**
   * Whether it is about a settled transfer without the bank's reference,
   * such as a payout a person settled by hand. The bank cannot be asked
   * about it, so nothing here can book its return.
   */
  cannotAsk: boolean
  /**
   * Whether a person kept this deposit settled after the bank took it back.
   * That is final, so nothing will book the return.
   */
  kept: boolean
  /**
   * Whether the ledger has a journal for the line that the break does
   * not hold: another line has it, or it was booked since.
   */
  booked: boolean
}

/**
 * The reasons that fit a break. More at the bank than in the ledger is
 * not a fee. A line the ledger has not booked is booked through its own
 * flow, and no reason stands in for that. Only a record that has ended,
 * one the bank cannot be asked about, or a deposit that a person kept, can
 * never book it, so then a person can accept the line. Once the
 * journal is there, the next check compares the two, and nothing is
 * accepted before it has.
 */
export const reasonsFor = (facts: BreakFacts): readonly ResolveReason[] =>
  REASONS_BY_TYPE[facts.type].filter(
    (reason) =>
      (reason !== 'BANK_FEE_ACCEPTED' || facts.bankShort) &&
      (facts.type !== 'not_in_ledger' ||
        ((facts.recordEnded || facts.cannotAsk || facts.kept) && !facts.booked))
  )

export const BREAK_TYPE_LABELS: Record<BreakType, string> = {
  duplicate_at_bank: 'Booked twice by the bank',
  amount_differs: 'Amounts differ',
  unknown_at_bank: 'Unknown bank line',
  not_in_ledger: 'Missing in the ledger',
  not_at_bank: 'Missing at the bank',
}

export const BREAK_TYPE_MEANINGS: Record<BreakType, string> = {
  duplicate_at_bank:
    'The bank booked this line, and it already has another line for the same movement.',
  amount_differs:
    'The bank and the ledger both have this movement, for different amounts.',
  unknown_at_bank:
    'The bank booked this line, and no single record here fits it.',
  not_in_ledger:
    'The bank booked this line for a record of ours, and the ledger has not booked it.',
  not_at_bank: `The ledger booked this movement, and no line of the bank matches it more than ${RECON_GRACE_DAYS} days later.`,
}

export const RESOLVE_REASON_LABELS: Record<ResolveReason, string> = {
  OFFSET_AT_BANK: 'Pair with the line that cancels it',
  BANK_FEE_ACCEPTED: 'Accept as a bank fee',
  EXPLAINED_OUTSIDE: 'Accept as explained',
}

/** The same once it is done, for a record of the past. */
export const RESOLVED_LABELS: Record<ResolveReason, string> = {
  OFFSET_AT_BANK: 'Paired with a line that cancels it',
  BANK_FEE_ACCEPTED: 'Accepted as a bank fee',
  EXPLAINED_OUTSIDE: 'Accepted as explained outside this app',
}

/** What each reason does, before a person presses it. */
export const RESOLVE_REASON_LINES: Record<ResolveReason, string> = {
  OFFSET_AT_BANK:
    'Use this when the bank booked the same amount back. The two lines cancel out, and both leave the difference.',
  BANK_FEE_ACCEPTED:
    'Use this when the bank confirms it kept a fee. Nothing is booked: the amount stays in the difference, marked as accepted.',
  EXPLAINED_OUTSIDE:
    'Use this when the cause is known and nothing more can be done here. Nothing is booked: the amount stays in the difference, marked as accepted, and the break leaves the open ones.',
}

export interface NextStepFacts extends BreakFacts {
  /** Whether the ledger's side is in another break of the same movement. */
  ledgerElsewhere: boolean
  lineKind: BankLineKind | null
  /** The state of the transfer it is about, if it is about one. */
  transferState: TransferState | null
  /** Whether background work still asks the bank about that transfer. */
  asking: boolean
  /** Whether the bank has an unused line that would cancel this one. */
  hasOffset: boolean
}

const CLEARS =
  'A later check then clears this break: they run about every 15 minutes.'

/** What to do about an open break, in plain words. */
export function nextStepOf(facts: NextStepFacts): string {
  switch (facts.type) {
    case 'duplicate_at_bank':
      return facts.hasOffset
        ? 'The bank has booked the same amount the other way. Check with the bank that it undoes this line, then pair the two.'
        : 'Ask the bank to book the extra line back. Once a statement has the line that undoes it, pair the two here.'
    case 'unknown_at_bank':
      return facts.hasOffset
        ? 'The bank has booked the same amount the other way. Check with the bank that the two belong together, then pair them.'
        : 'Ask the bank what this line is. If it books the amount back, pair the two lines here. If the cause is known and nothing more can be done here, accept it as explained.'
    case 'amount_differs':
      if (facts.ledgerElsewhere) {
        return 'The amount of the ledger is in an earlier break, from when the bank had no line for it. This break holds the line that came since. Ask the bank why it booked this amount. Once the cause is known, accept this line as explained too.'
      }
      return facts.bankShort
        ? 'Ask the bank whether it kept a fee. If it did, accept it as a bank fee. The ledger stays as it is.'
        : 'Ask the bank why its amount is not ours. Once the cause is known, accept it as explained. The ledger stays as it is.'
    case 'not_at_bank':
      return 'Ask the bank where this movement is. If a later statement has it, this break clears by itself. If the cause is known and nothing more can be done here, accept it as explained.'
    case 'not_in_ledger':
      return bookItStep(facts)
  }
}

const ENDED =
  'If the cause is known and nothing more can be done here, accept it as explained.'

function bookItStep(facts: NextStepFacts) {
  const { transferState, asking, lineKind, recordEnded } = facts
  if (facts.booked) {
    return 'Nothing for now. The ledger has booked this movement since. A later check compares the two: they run about every 15 minutes.'
  }
  if (transferState === null) {
    if (recordEnded) {
      return `The order has ended here, so it cannot take in this settlement. Ask the broker what it is for. ${ENDED}`
    }
    return `Open the order. The broker settled a fill that is not booked here yet. If the order is stuck, end it at the broker from its page, which books the fills it has. ${CLEARS}`
  }
  if (transferState === 'parked') {
    return `Open the transfer and resolve it the way the bank booked it. ${CLEARS}`
  }
  if (recordEnded) {
    return `The transfer has ended here, so it cannot book this line. Ask the bank to undo it. If a later statement has the same amount the other way under the same reference, as a return, the two cancel out and this break clears. ${ENDED}`
  }
  if (facts.cannotAsk) {
    return 'The bank sent the money back, and this transfer has no reference to ask the bank by, so the app cannot book the return. The ledger and the customer still see the transfer as settled. Raise it with engineering and finance, who settle it with the customer outside this app. Once that is done, accept it as explained.'
  }
  if (facts.kept) {
    return 'The bank took this deposit back, and a person kept it settled. The customer keeps the money, the platform bears the loss, and nothing more is booked. Accept it as explained.'
  }
  if (transferState === 'settled' && lineKind === 'return' && !asking) {
    return `The bank sent the money back after the app had stopped asking. Ask an engineer to have the bank asked once more, as the reconciliation runbook says. That books the return. ${CLEARS}`
  }
  return `Open the transfer: its page says what it waits for. ${CLEARS}`
}
