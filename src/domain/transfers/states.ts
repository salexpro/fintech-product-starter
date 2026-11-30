import { defineStateMachine, type StateMachine } from '../shared/state-machine'
import type { TransferKind } from './transfer'

/**
 * The states of a transfer, one machine per kind. These are the
 * product's own words, for the code and for staff. A customer is shown
 * a shorter list, in display.ts.
 *
 * `parked` is the same idea in both: background work could not finish
 * the transfer and has stopped trying, so a person has to look. A
 * parked transfer keeps what it had set aside. Nothing in this version
 * moves a transfer out of `parked`. The moves listed for it are the
 * ones a member of staff will make, back to where the transfer was or
 * on to an end.
 */

/**
 * A deposit, a bank transfer in.
 *
 * - `created`: the customer asked. Nothing has been sent yet.
 * - `submitted`: the provider took the instruction. The amount shows
 *   as pending in the customer's balance.
 * - `pending`: the bank has confirmed it is on its way.
 * - `settled`: the money arrived and can be spent. A bank can still
 *   send a transfer back after this, so it is not an end.
 * - `returned`: the bank sent it back. The ledger is as before.
 * - `failed`: the provider refused it or reported it failed.
 * - `parked`: waiting for a person.
 */
export const DEPOSIT_STATES = [
  'created',
  'submitted',
  'pending',
  'settled',
  'returned',
  'failed',
  'parked',
] as const
export type DepositState = (typeof DEPOSIT_STATES)[number]

export const depositMachine = defineStateMachine({
  name: 'deposit',
  states: DEPOSIT_STATES,
  initial: 'created',
  transitions: {
    created: ['submitted', 'failed', 'parked'],
    submitted: ['pending', 'settled', 'returned', 'failed', 'parked'],
    pending: ['settled', 'returned', 'failed', 'parked'],
    // A late return. It is parked when the customer has spent the money
    settled: ['returned', 'parked'],
    parked: [
      'created',
      'submitted',
      'pending',
      'settled',
      'returned',
      'failed',
    ],
  },
  terminal: ['returned', 'failed'],
})

/**
 * A withdrawal, to a bank or to an address on chain.
 *
 * - `created`: the customer asked, and the amount is locked.
 * - `held`: screening wants a person to look first.
 * - `submitting`: cleared, and about to be handed to the provider.
 * - `submitted`: the provider took the payout.
 * - `settled`: the money left the platform.
 * - `rejected`: a person refused it after a hold. The lock is undone.
 * - `failed`: the provider refused it or reported it failed, or the
 *   customer removed the address of a send before it went out. The
 *   lock is undone.
 * - `returned`: the payout came back. The money is the customer's
 *   again.
 * - `parked`: waiting for a person. The lock stays.
 */
export const WITHDRAWAL_STATES = [
  'created',
  'held',
  'submitting',
  'submitted',
  'settled',
  'rejected',
  'failed',
  'returned',
  'parked',
] as const
export type WithdrawalState = (typeof WITHDRAWAL_STATES)[number]

export const withdrawalMachine = defineStateMachine({
  name: 'withdrawal',
  states: WITHDRAWAL_STATES,
  initial: 'created',
  transitions: {
    // `failed` before the payout: the address of a send was removed
    created: ['held', 'submitting', 'failed', 'parked'],
    held: ['submitting', 'rejected', 'failed'],
    submitting: ['submitted', 'failed', 'parked'],
    submitted: ['settled', 'returned', 'failed', 'parked'],
    // A payout the receiving bank sends back after it looked final
    settled: ['returned'],
    parked: ['created', 'submitting', 'submitted', 'failed'],
  },
  terminal: ['rejected', 'failed', 'returned'],
})

export type TransferState = DepositState | WithdrawalState

/** Every state of either kind, each once. For the column's CHECK. */
export const TRANSFER_STATES: readonly TransferState[] = [
  ...new Set<TransferState>([...DEPOSIT_STATES, ...WITHDRAWAL_STATES]),
]

/** The states of each kind. A row of one kind never holds a state of the other. */
export const STATES_BY_KIND = {
  deposit: DEPOSIT_STATES,
  withdrawal: WITHDRAWAL_STATES,
} as const satisfies Record<TransferKind, readonly TransferState[]>

const MACHINES = {
  deposit: depositMachine,
  withdrawal: withdrawalMachine,
} as const

/** The machine of a kind, typed loosely for code that handles both. */
export function machineFor(kind: TransferKind): StateMachine<TransferState> {
  return MACHINES[kind] as unknown as StateMachine<TransferState>
}

/**
 * The states in which the provider is asked for a status again when
 * `next_attempt_at` comes. A settled bank transfer is among them for a
 * while, because a bank can still return it.
 */
const WATCHED: Record<TransferKind, readonly TransferState[]> = {
  deposit: ['submitted', 'pending', 'settled'],
  withdrawal: ['submitted', 'settled'],
}

export function isWatchedState(
  kind: TransferKind,
  state: TransferState
): boolean {
  return WATCHED[kind].includes(state)
}

/**
 * The states background work moves on by itself. A transfer in one of
 * them whose outbox event has been given up on waits for a person to
 * requeue that event, and the status sweeper counts it as stuck.
 */
const IN_FLIGHT: Record<TransferKind, readonly TransferState[]> = {
  deposit: ['created', 'submitted', 'pending'],
  withdrawal: ['created', 'submitting', 'submitted'],
}

export function isInFlightState(
  kind: TransferKind,
  state: TransferState
): boolean {
  return IN_FLIGHT[kind].includes(state)
}

/** Every in-flight state of either kind, for a query. */
export const IN_FLIGHT_STATES: readonly TransferState[] = [
  ...new Set<TransferState>([...IN_FLIGHT.deposit, ...IN_FLIGHT.withdrawal]),
]

/**
 * The states that mean the transfer did not happen. A stored "created"
 * answer for a transfer in one of them must not be sent again as a
 * success (ADR 0005).
 */
const CLOSED: readonly TransferState[] = ['failed', 'rejected', 'returned']

export function isClosedState(state: TransferState): boolean {
  return CLOSED.includes(state)
}
