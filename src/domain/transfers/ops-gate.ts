import { HOLD_OPS_COPY } from '~domain/compliance/hold-copy'
import type { HoldReason } from '~domain/compliance/holds'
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
import { TRANSFER_REASONS } from './reasons'
import { MAX_STATUS_CHECKS } from './schedule'
import { parkedExits, type TransferState } from './states'
import type { TransferKind } from './transfer'

/**
 * What a member of staff may do with a parked transfer, and for each
 * thing they may not, why. One pure function answers it, and two
 * places ask: the server before it moves the transfer, and the ops
 * screen to show each way out disabled with its reason.
 *
 * A parked transfer has a few ways out (parkedExits in states.ts):
 * back to the step it stopped at, or on to an end a person knows of.
 * Each way out is an action of its own, named by the state it goes to.
 * The moves themselves are unparkTransfer's, in
 * src/server/transfers/moves.ts. This file only decides who may ask
 * for one, and says what each does in words.
 */

/** The permission that lets a person move a parked transfer. */
export const TRANSFER_RESOLVE_PERMISSION =
  'ops:transfers:resolve' satisfies Permission

/**
 * Every state a parked transfer can be sent to, of either kind, in the
 * order of the path. The gate answers for each of them, and allows
 * only the ones parkedExits lists for the transfer.
 */
export const TRANSFER_EXITS = [
  'created',
  'submitting',
  'submitted',
  'pending',
  'settled',
  'returned',
  'failed',
] as const satisfies readonly TransferState[]
export type TransferExit = (typeof TRANSFER_EXITS)[number]

export function isTransferExit(value: unknown): value is TransferExit {
  return (
    typeof value === 'string' &&
    (TRANSFER_EXITS as readonly string[]).includes(value)
  )
}

/**
 * The codes the API answers with when a transfer refuses a way out. A
 * copy that is out of date is not one of them: that is STALE_RECORD,
 * the same for every record (see docs/api.md).
 */
export const TRANSFER_OPS_ERROR_CODES = {
  /** The transfer is not parked, so there is nothing to resolve. */
  not_parked: 'TRANSFER_NOT_PARKED',
  /** The transfer cannot go there from the step it was parked at. */
  exit_not_allowed: 'TRANSFER_EXIT_NOT_ALLOWED',
  /** The provider never received the payout, so it cannot be settled. */
  not_handed_over: 'TRANSFER_NOT_HANDED_OVER',
  /** The transfer is about the caller's own customer account. */
  own_customer: 'TRANSFER_OWN_CUSTOMER',
} as const

/**
 * Why a way out is not open, as stable codes. They are checked in this
 * order, and the first that applies is the answer.
 */
export const TRANSFER_GATE_REASONS = [
  TRANSFER_OPS_ERROR_CODES.not_parked,
  TRANSFER_OPS_ERROR_CODES.exit_not_allowed,
  TRANSFER_OPS_ERROR_CODES.not_handed_over,
  /** The person's role does not let them resolve transfers. */
  'TRANSFER_RESOLVE_NOT_PERMITTED',
  TRANSFER_OPS_ERROR_CODES.own_customer,
  /** In demo mode: it was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type TransferGateReason = (typeof TRANSFER_GATE_REASONS)[number]

export type TransferActionAnswer = GateAnswer<TransferGateReason>

export type TransferActionGate = Gate<TransferExit, TransferGateReason>

/** The sentence for each reason. */
export const TRANSFER_GATE_MESSAGES: Record<TransferGateReason, string> = {
  TRANSFER_NOT_PARKED: 'Only a parked transfer can be resolved.',
  TRANSFER_EXIT_NOT_ALLOWED:
    'This transfer cannot go there from the step it was parked at.',
  TRANSFER_NOT_HANDED_OVER:
    'The provider never received this payout, so it cannot be settled.',
  TRANSFER_RESOLVE_NOT_PERMITTED:
    'Your role can look at transfers but cannot resolve them.',
  TRANSFER_OWN_CUSTOMER:
    'This transfer is about your own account. Someone else in ops has to resolve it.',
  DEMO_OTHER_TOUR: otherTourMessage('Morgan'),
}

export interface TransferGateInput {
  /** The transfer as it is now. */
  transfer: {
    kind: TransferKind
    state: TransferState
    /** The state it was parked from, or null while it is not parked. */
    parkedFrom: TransferState | null
    /** Why it was parked, for a parked one (TRANSFER_REASONS). */
    failureReason?: string | null
  }
  /**
   * Whether the provider may have the transfer, as its latest park
   * recorded it (`providerMayHave`). Null when the park did not say.
   */
  providerMayHave?: boolean | null
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer the transfer belongs to. */
  customerUserId: string | null
  /**
   * In demo mode only: the journey the transfer was made in, and the
   * caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
}

/**
 * The states a payout can be parked from once the provider took it
 * (PARKED_EXITS in states.ts): it is `submitted` when the provider
 * answered the hand-over with its reference. A payout parked there has
 * reached the provider, whatever its park says.
 */
export const WITHDRAWAL_PARKS_AT_PROVIDER = [
  'submitted',
] as const satisfies readonly TransferState[]

/**
 * Whether the provider may have a parked transfer.
 *
 * - A payout parked after the hand-over (WITHDRAWAL_PARKS_AT_PROVIDER)
 *   has reached the provider: true, whatever its park recorded, since
 *   no park there can say otherwise.
 * - Otherwise what the park recorded (`providerMayHave`) wins.
 * - A park that did not say is read from its facts: a payout parked on
 *   its way to the provider (`submitting`) because its tries ran out may
 *   be with it. The retry lane records that now, and parks written
 *   before it did say nothing.
 * - Null when neither the park nor its facts say.
 *
 * The detail page, the gate on the screen and the resolve request all
 * read it through here.
 */
export function providerMayHaveOf(
  transfer: {
    kind: TransferKind
    parkedFrom: TransferState | null
    failureReason?: string | null
  },
  recorded: boolean | null
): boolean | null {
  if (transfer.kind !== 'withdrawal') return recorded
  if (
    (
      WITHDRAWAL_PARKS_AT_PROVIDER as readonly (TransferState | null)[]
    ).includes(transfer.parkedFrom)
  ) {
    return true
  }
  if (recorded !== null) return recorded
  return transfer.parkedFrom === 'submitting' &&
    transfer.failureReason === TRANSFER_REASONS.provider_retries_exhausted
    ? true
    : null
}

/**
 * Whether a parked payout never reached the provider: parked on its way
 * there (`submitting`), with a park that says the provider cannot have
 * it, or parked because the customer could not be paid before any try
 * to hand it over (the park then says nothing of the provider).
 * Settling it would post a payout that never went out.
 */
export function neverHandedOver(
  input: Pick<TransferGateInput, 'transfer' | 'providerMayHave'>
): boolean {
  const { transfer } = input
  if (transfer.kind !== 'withdrawal' || transfer.parkedFrom !== 'submitting') {
    return false
  }
  const providerMayHave = providerMayHaveOf(
    transfer,
    input.providerMayHave ?? null
  )
  if (providerMayHave === false) return true
  return (
    providerMayHave === null &&
    transfer.failureReason === TRANSFER_REASONS.customer_not_payable
  )
}

/** Whether the machine lets this transfer go there out of `parked`. */
function exitAllowed(
  transfer: TransferGateInput['transfer'],
  to: TransferExit
): boolean {
  return (
    transfer.parkedFrom !== null &&
    parkedExits(transfer.kind, transfer.parkedFrom).includes(to)
  )
}

/**
 * Whether this person may send the transfer to `to` now.
 *
 * The rules, in order:
 *
 * 1. The transfer is parked. Anything else is moved by background
 *    work, or has ended.
 * 2. The way out is one parkedExits allows from the state it was
 *    parked at: back to it, or on to an end. Never further along.
 * 3. A payout the provider never received is not settled
 *    (neverHandedOver).
 * 4. The person holds the permission to resolve transfers.
 * 5. The person is not the customer the transfer belongs to. Staff can
 *    be customers too, and nobody resolves their own money.
 * 6. In demo mode, the person's browser made the transfer, or the demo
 *    world did.
 *
 * Failing a payout the provider may have taken needs a note of its
 * own as well (noteFitsPark), which the request checks.
 */
export function transferExitAnswer(
  input: TransferGateInput,
  to: TransferExit
): TransferActionAnswer {
  const message = (reason: TransferGateReason) => TRANSFER_GATE_MESSAGES[reason]
  return firstRefusal<TransferGateReason>([
    needsState(
      { state: input.transfer.state, accepted: ['parked'] },
      'TRANSFER_NOT_PARKED',
      message('TRANSFER_NOT_PARKED')
    ),
    {
      passes: exitAllowed(input.transfer, to),
      reason: 'TRANSFER_EXIT_NOT_ALLOWED',
      message: message('TRANSFER_EXIT_NOT_ALLOWED'),
    },
    {
      passes: !(to === 'settled' && neverHandedOver(input)),
      reason: 'TRANSFER_NOT_HANDED_OVER',
      message: message('TRANSFER_NOT_HANDED_OVER'),
    },
    needsPermission(
      {
        permissions: input.permissions,
        permission: TRANSFER_RESOLVE_PERMISSION,
      },
      'TRANSFER_RESOLVE_NOT_PERMITTED',
      message('TRANSFER_RESOLVE_NOT_PERMITTED')
    ),
    needsAnotherPerson(
      { actorId: input.actorId, ownerUserId: input.customerUserId },
      'TRANSFER_OWN_CUSTOMER',
      message('TRANSFER_OWN_CUSTOMER')
    ),
    needsSameTour(input.journey, 'Morgan'),
  ])
}

/** The answer for every way out, asked one by one. */
export function transferActionGate(
  input: TransferGateInput
): TransferActionGate {
  return gateOf(TRANSFER_EXITS, (to) => transferExitAnswer(input, to))
}

/**
 * What a way out does, as unparkTransfer does it:
 *
 * - `resume`: back to the state it was parked from, to carry on.
 * - `settle`: posts the settlement.
 * - `fail`: undoes what was posted, and gives locked money back.
 * - `return`: undoes what was posted, as a return from the bank.
 *
 * A way back takes precedence: a deposit parked at `settled` that goes
 * to `settled` carries on, and posts nothing.
 */
export const EXIT_EFFECTS = ['resume', 'settle', 'fail', 'return'] as const
export type ExitEffect = (typeof EXIT_EFFECTS)[number]

export function exitEffectOf(
  parkedFrom: TransferState,
  to: TransferExit
): ExitEffect {
  if (to === parkedFrom) return 'resume'
  if (to === 'settled') return 'settle'
  if (to === 'returned') return 'return'
  if (to === 'failed') return 'fail'
  // Any other state is only ever a way back, which is handled above
  return 'resume'
}

/** What the question whether a way out passes a freeze needs of a transfer. */
export interface FreezeFacts {
  kind: TransferKind
  /**
   * Whether the account was frozen after the customer asked for it, or after
   * a person last sent it on (wasFrozenSince in src/domain/customers).
   */
  frozenSince: boolean
}

/**
 * Whether a way out sends a payout on to its hand-over, where a freeze stops
 * it. No freeze stops a deposit that was tried, nor a payout the provider has.
 */
export const sendsPayoutOn = (kind: TransferKind, to: TransferExit): boolean =>
  kind === 'withdrawal' && (to === 'created' || to === 'submitting')

/**
 * Whether carrying on takes a payout past a freeze. What a customer asked for
 * before a freeze stops at its hand-over, whatever it was parked for, and a
 * person who carries on lets it go out after all.
 */
export const passesFreeze = (
  { kind, frozenSince }: FreezeFacts,
  to: TransferExit
): boolean => frozenSince && sendsPayoutOn(kind, to)

/** One way out of `parked` for a transfer, and what it does. */
export interface TransferExitOption {
  to: TransferExit
  effect: ExitEffect
}

/**
 * The ways out of `parked` for a transfer, in the order parkedExits
 * lists them. None for a transfer that is not parked.
 */
export function exitOptionsOf(
  transfer: TransferGateInput['transfer']
): TransferExitOption[] {
  if (transfer.state !== 'parked' || transfer.parkedFrom === null) return []
  const parkedFrom = transfer.parkedFrom
  return parkedExits(transfer.kind, parkedFrom)
    .filter(isTransferExit)
    .map((to) => ({ to, effect: exitEffectOf(parkedFrom, to) }))
}

/** The words on the button of each way out. */
export const EXIT_EFFECT_LABELS: Record<ExitEffect, string> = {
  resume: 'Carry on',
  settle: 'Mark settled',
  fail: 'Mark failed',
  return: 'Mark returned',
}

/**
 * The words on the button. A deposit parked at `settled` is one the bank
 * took back: there is no step to carry on with, only a loss to accept.
 */
export const exitLabelOf = (
  parkedFrom: TransferState,
  to: TransferExit
): string =>
  parkedFrom === 'settled' && to === 'settled'
    ? 'Keep it settled'
    : EXIT_EFFECT_LABELS[exitEffectOf(parkedFrom, to)]

/** Said wherever a person can fail a payout the provider may have. */
export const PROVIDER_MAY_HAVE_WARNING =
  'The provider may have taken this payout. Ask it first, and settle it if there is one. Failing a payout the provider took pays the customer twice.'

/** What carrying on does, by kind and the step it goes back to. */
const RESUME_LINES: Record<
  TransferKind,
  Partial<Record<TransferState, string>>
> = {
  deposit: {
    created:
      'Carry on from the step it stopped at: the bank is asked to take it again, under the same key. A bank that honours the key acts once.',
    submitted:
      'Carry on from the step it stopped at: the bank is asked where it stands again, with a fresh set of checks.',
    pending:
      'Carry on from the step it stopped at: the bank is asked where it stands again, with a fresh set of checks.',
    settled:
      'Keep it settled although the bank took the money back. The customer keeps the money and the platform bears the loss. This is final: the bank is not asked about this deposit again.',
  },
  withdrawal: {
    created:
      'Carry on from the step it stopped at: it is screened again, and paid out if screening clears it.',
    submitting:
      'Carry on from the step it stopped at: the payout is sent again, under the same key. A provider that honours the key pays it once.',
    submitted:
      'Carry on from the step it stopped at: the provider is asked where the payout stands again.',
  },
}

const END_LINES: Record<
  TransferKind,
  Record<Exclude<ExitEffect, 'resume'>, string>
> = {
  deposit: {
    settle:
      'Mark it settled and post the settlement. The money becomes available to the customer.',
    fail: 'Mark it failed and undo what was posted. Nothing stays in the balance of the customer.',
    return:
      'Mark it returned and undo what was posted. The money leaves the balance of the customer.',
  },
  withdrawal: {
    settle:
      'Mark it settled and post the settlement. The locked money leaves the platform.',
    fail: 'Mark it failed and give the money back. The lock is undone.',
    return: 'Mark it returned and give the money back. The lock is undone.',
  },
}

/** One plain line on what a way out does to the transfer and the money. */
export function exitLineOf(
  kind: TransferKind,
  parkedFrom: TransferState,
  to: TransferExit,
  /** What carrying on depends on: why it was parked, and a freeze since. */
  stopped: { reason?: string | null; frozenSince?: boolean } = {}
): string {
  const effect = exitEffectOf(parkedFrom, to)
  if (effect !== 'resume') return END_LINES[kind][effect]
  if (stopped.reason === TRANSFER_REASONS.customer_not_payable) {
    return 'Pay it out after all. It stopped because the customer could not be paid. They are checked once more, and the payout goes out only if they can be paid now.'
  }
  if (passesFreeze({ kind, frozenSince: stopped.frozenSince ?? false }, to)) {
    return 'Pay it out after all. The account was frozen after the customer asked for it, so it would not go out by itself. The customer is checked once more, and the payout goes out only if they can be paid now.'
  }
  return (
    RESUME_LINES[kind][parkedFrom] ??
    'Carry on from the step it stopped at. Background work takes it from there.'
  )
}

/**
 * Why a person resolved a parked transfer, from a fixed list. Never
 * free text: the note is stored in tables that cannot be edited. It is
 * the reason of the move and of the audit row.
 */
export const TRANSFER_RESOLVE_NOTES = [
  'CONFIRMED_WITH_BANK',
  'CONFIRMED_WITH_PROVIDER',
  'PROVIDER_WORKING_AGAIN',
  'CUSTOMER_PAYABLE_AGAIN',
  'CUSTOMER_REQUEST',
  'DUPLICATE',
] as const
export type TransferResolveNote = (typeof TRANSFER_RESOLVE_NOTES)[number]

export const TRANSFER_RESOLVE_NOTE_LABELS: Record<TransferResolveNote, string> =
  {
    CONFIRMED_WITH_BANK: 'Confirmed with the bank',
    CONFIRMED_WITH_PROVIDER: 'Confirmed with the provider',
    PROVIDER_WORKING_AGAIN: 'The provider is working again',
    CUSTOMER_PAYABLE_AGAIN: 'The customer can be paid again',
    CUSTOMER_REQUEST: 'The customer asked',
    DUPLICATE: 'A duplicate of another transfer',
  }

/** The notes that fit each way out, in the order a person picks from. */
export const RESOLVE_NOTES_BY_EFFECT: Record<
  ExitEffect,
  readonly TransferResolveNote[]
> = {
  resume: [
    'PROVIDER_WORKING_AGAIN',
    'CUSTOMER_PAYABLE_AGAIN',
    'CONFIRMED_WITH_BANK',
    'CONFIRMED_WITH_PROVIDER',
  ],
  settle: ['CONFIRMED_WITH_BANK', 'CONFIRMED_WITH_PROVIDER'],
  fail: [
    'CONFIRMED_WITH_BANK',
    'CONFIRMED_WITH_PROVIDER',
    'CUSTOMER_REQUEST',
    'DUPLICATE',
  ],
  return: ['CONFIRMED_WITH_BANK', 'CONFIRMED_WITH_PROVIDER'],
}

export function isTransferResolveNote(
  value: unknown
): value is TransferResolveNote {
  return (
    typeof value === 'string' &&
    (TRANSFER_RESOLVE_NOTES as readonly string[]).includes(value)
  )
}

/** Whether a note fits a way out. */
export function noteFitsEffect(
  note: TransferResolveNote,
  effect: ExitEffect
): boolean {
  return RESOLVE_NOTES_BY_EFFECT[effect].includes(note)
}

/**
 * The codes the API answers with when a note does not fit what the park
 * recorded. A note that fits no way out at all is a request that is not
 * valid instead (422).
 */
export const TRANSFER_RESOLVE_ERROR_CODES = {
  /** Failing a payout the provider may have taken, without its word. */
  provider_not_confirmed: 'TRANSFER_PROVIDER_NOT_CONFIRMED',
} as const

export const TRANSFER_PROVIDER_NOT_CONFIRMED_MESSAGE =
  'The provider may have taken this payout. Mark it failed only once the provider confirms it did not, with that note.'

/**
 * The notes that fit a way out of this park. When the provider may have
 * taken a payout, failing it pays the customer twice if it did, so only
 * the provider's word that it did not fits.
 */
export function resolveNotesFor(
  effect: ExitEffect,
  park: { providerMayHave: boolean | null }
): readonly TransferResolveNote[] {
  if (effect === 'fail' && park.providerMayHave === true) {
    return ['CONFIRMED_WITH_PROVIDER']
  }
  return RESOLVE_NOTES_BY_EFFECT[effect]
}

/** Whether a note fits a way out of this park (resolveNotesFor). */
export function noteFitsPark(
  note: TransferResolveNote,
  effect: ExitEffect,
  park: { providerMayHave: boolean | null }
): boolean {
  return resolveNotesFor(effect, park).includes(note)
}

/** Why a transfer was parked, in words for ops. */
export interface ParkReasonCopy {
  /** A few words, for a list. */
  label: string
  /** What it means, and what to look at first. */
  meaning: string
}

const PARK_REASON_COPY: Readonly<Record<string, ParkReasonCopy>> = {
  [TRANSFER_REASONS.provider_retries_exhausted]: {
    label: 'The provider stayed down',
    meaning:
      'Every try to hand it over failed in a way worth trying again. The provider may still have acted on it, so ask it first.',
  },
  [TRANSFER_REASONS.refused_on_retry]: {
    label: 'Refused after an earlier try',
    meaning:
      'The provider refused it, but an earlier try may have reached it. Ask the provider whether it holds this transfer before you end it.',
  },
  [TRANSFER_REASONS.status_checks_exhausted]: {
    label: 'No final answer',
    meaning: `The provider was asked ${MAX_STATUS_CHECKS} times where it stands and never said how it ended.`,
  },
  [TRANSFER_REASONS.status_unreadable]: {
    label: 'An answer that could not be read',
    meaning:
      'The provider answered with something the app could not act on. Nothing was undone on a guess.',
  },
  [TRANSFER_REASONS.late_return_uncovered]: {
    label: 'A late return the customer could not cover',
    meaning:
      'The bank sent a settled deposit back after the customer spent the money. The ledger was left as it was.',
  },
  [TRANSFER_REASONS.customer_not_payable]: {
    label: 'The customer could not be paid',
    meaning:
      'When the payout was due, the account was frozen or had been since the customer asked, or the customer role was gone. Nothing was sent.',
  },
  [TRANSFER_REASONS.destination_removed]: {
    label: 'The customer removed the address',
    meaning:
      'The customer took the address off their list after an earlier try that may have reached the custodian. Carrying on parks it again. Ask the custodian whether it holds the send, then settle it or mark it failed.',
  },
  [TRANSFER_REASONS.travel_rule_not_satisfied]: {
    label: 'No satisfied Travel Rule record',
    meaning:
      'The payout of this send came due without one, as for a send from before the app kept them. Carrying on parks it again. Ask the custodian whether it holds the send, then settle it or mark it failed.',
  },
}

/** The words for why a transfer was parked. A code this file does not know is shown as it is. */
export function parkReasonCopy(reason: string | null): ParkReasonCopy {
  if (reason !== null && Object.hasOwn(PARK_REASON_COPY, reason)) {
    return PARK_REASON_COPY[reason]
  }
  return {
    label: reason ?? 'No reason given',
    meaning: 'Background work stopped, and a person has to decide what next.',
  }
}

/** Every reason code a transfer stores, in a few words, for ops. */
const REASON_LABELS: Readonly<Record<string, string>> = {
  [TRANSFER_REASONS.returned_by_bank]: 'Sent back by the bank',
  [TRANSFER_REASONS.late_return_uncovered]:
    PARK_REASON_COPY[TRANSFER_REASONS.late_return_uncovered].label,
  [TRANSFER_REASONS.status_checks_exhausted]:
    PARK_REASON_COPY[TRANSFER_REASONS.status_checks_exhausted].label,
  [TRANSFER_REASONS.status_unreadable]:
    PARK_REASON_COPY[TRANSFER_REASONS.status_unreadable].label,
  [TRANSFER_REASONS.provider_retries_exhausted]:
    PARK_REASON_COPY[TRANSFER_REASONS.provider_retries_exhausted].label,
  [TRANSFER_REASONS.refused_on_retry]:
    PARK_REASON_COPY[TRANSFER_REASONS.refused_on_retry].label,
  [TRANSFER_REASONS.provider_failed]: 'The provider reported it failed',
  [TRANSFER_REASONS.send_failed_on_network]: 'The send failed on the network',
  [TRANSFER_REASONS.screening_released]: 'Released after a review',
  [TRANSFER_REASONS.screening_rejected]: 'Rejected after a review',
  [TRANSFER_REASONS.destination_removed]:
    PARK_REASON_COPY[TRANSFER_REASONS.destination_removed].label,
  [TRANSFER_REASONS.customer_not_payable]:
    PARK_REASON_COPY[TRANSFER_REASONS.customer_not_payable].label,
  [TRANSFER_REASONS.account_frozen]:
    'The account was frozen before it was sent',
  [TRANSFER_REASONS.travel_rule_satisfied]:
    'Its Travel Rule record is satisfied',
  [TRANSFER_REASONS.recipient_not_confirmed]:
    'The provider did not confirm the recipient',
  [TRANSFER_REASONS.travel_rule_declined]:
    'The provider declined the Travel Rule details',
  [TRANSFER_REASONS.travel_rule_rejected]: 'Rejected at the Travel Rule review',
  [TRANSFER_REASONS.travel_rule_missing]:
    'Made before Travel Rule records, so stopped',
  [TRANSFER_REASONS.travel_rule_not_satisfied]:
    PARK_REASON_COPY[TRANSFER_REASONS.travel_rule_not_satisfied].label,
  [TRANSFER_REASONS.resumed]: 'Sent back to carry on',
  [TRANSFER_REASONS.ended_by_lost_run]:
    'Ended by a step that was lost. Only the ledger kept it',
  PROVIDER_REJECTED: 'The provider refused it',
  ...TRANSFER_RESOLVE_NOTE_LABELS,
}

/** A reason code of a transfer in a few words, or null for one this file does not know. */
export function transferReasonLabel(reason: string | null): string | null {
  if (reason === null) return null
  if (Object.hasOwn(REASON_LABELS, reason)) return REASON_LABELS[reason]
  // Why screening held it, in the words of the hold
  return Object.hasOwn(HOLD_OPS_COPY, reason)
    ? HOLD_OPS_COPY[reason as HoldReason].label
    : null
}
