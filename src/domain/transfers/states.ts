import { defineStateMachine, type StateMachine } from '../shared/state-machine'
import type { TransferKind } from './transfer'

/**
 * The states of a transfer, one machine per kind. These are the
 * product's own words, for the code and for staff. A customer is shown
 * a shorter list, in display.ts.
 *
 * `parked` is the same idea in both: background work could not finish
 * the transfer and has stopped trying, so a person has to look. A
 * parked transfer keeps what it had set aside, and remembers the state
 * it was parked from. Only a person moves it out of `parked`: back to
 * that state, or on to an end they decided (parkedExits). The moves
 * listed for `parked` in each machine are all of those together.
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
 * - `exchanging`: a send to an address waits for its Travel Rule
 *   record (src/domain/travel-rule). A bank payout skips it.
 * - `submitting`: cleared, and about to be handed to the provider.
 * - `submitted`: the provider took the payout.
 * - `settled`: the money left the platform.
 * - `rejected`: a person refused it in a review. The lock is undone.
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
  'exchanging',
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
    created: ['held', 'exchanging', 'submitting', 'failed', 'parked'],
    held: ['exchanging', 'submitting', 'rejected', 'failed'],
    // Never parked: a record that cannot go on waits in its own queue
    exchanging: ['submitting', 'failed', 'rejected'],
    submitting: ['submitted', 'failed', 'parked'],
    submitted: ['settled', 'returned', 'failed', 'parked'],
    // A payout the receiving bank sends back after it looked final
    settled: ['returned'],
    // `settled` when a person learns the bank paid it out after all
    parked: ['created', 'submitting', 'submitted', 'settled', 'failed'],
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
 * Where a parked transfer may go, by the state it was parked from.
 *
 * - Back to that state, to carry on where it stopped. Never further on
 *   along the path: a withdrawal parked before screening is never sent
 *   to the payout, and one parked before the provider took it is never
 *   marked as taken.
 * - On to an end, when a person knows how the transfer ended outside
 *   the platform. `settled` only where the provider had the transfer:
 *   a withdrawal the bank paid out after all, a deposit the bank says
 *   arrived. `failed` and `returned` undo what was posted.
 *
 * A state a transfer is never parked from has no exits.
 */
const PARKED_EXITS: {
  deposit: Partial<Record<DepositState, readonly DepositState[]>>
  withdrawal: Partial<Record<WithdrawalState, readonly WithdrawalState[]>>
} = {
  deposit: {
    created: ['created', 'failed'],
    submitted: ['submitted', 'settled', 'returned', 'failed'],
    pending: ['pending', 'settled', 'returned', 'failed'],
    // A late return the customer could not cover: it stays settled, or
    // the return is booked once the money is there
    settled: ['settled', 'returned'],
  },
  withdrawal: {
    created: ['created', 'failed'],
    submitting: ['submitting', 'settled', 'failed'],
    submitted: ['submitted', 'settled', 'failed'],
  },
}

/** The states each kind can be parked from, in the order of its path. */
export const PARKABLE_STATES = {
  deposit: Object.keys(PARKED_EXITS.deposit) as DepositState[],
  withdrawal: Object.keys(PARKED_EXITS.withdrawal) as WithdrawalState[],
} as const satisfies Record<TransferKind, readonly TransferState[]>

export function parkedExits(
  kind: TransferKind,
  parkedFrom: TransferState
): readonly TransferState[] {
  const exits = PARKED_EXITS[kind] as Partial<
    Record<TransferState, readonly TransferState[]>
  >
  return Object.hasOwn(exits, parkedFrom) ? (exits[parkedFrom] ?? []) : []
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
  withdrawal: ['created', 'exchanging', 'submitting', 'submitted'],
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
export const CLOSED_STATES: readonly TransferState[] = [
  'failed',
  'rejected',
  'returned',
]

export function isClosedState(state: TransferState): boolean {
  return CLOSED_STATES.includes(state)
}
