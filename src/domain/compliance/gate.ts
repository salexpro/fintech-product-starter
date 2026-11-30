import type { Permission } from '../authz/permissions'
import {
  HOLD_ACTIONS,
  HOLD_ERROR_CODES,
  type HoldAction,
  type HoldState,
} from './holds'

/**
 * What a person may do with a hold, and for each thing they may not,
 * why. One pure function answers it, and two places ask:
 *
 * - The server, before it decides a hold. A refusal there is final.
 * - The ops screen, to show each button disabled with the reason under
 *   it, instead of a button that fails after a click.
 *
 * Both read the same answer, so the screen never offers what the
 * server would refuse, and never hides what it would allow.
 */

/** The permission that lets a person release or reject a hold. */
export const HOLD_DECIDE_PERMISSION = 'ops:holds:decide' satisfies Permission

/**
 * Why an action is not open, as stable codes. They are checked in this
 * order, and the first that applies is the answer.
 */
export const HOLD_GATE_REASONS = [
  /** The hold was released or rejected already. A hold is decided once. */
  HOLD_ERROR_CODES.decided,
  /** The person's role does not let them decide holds. */
  'HOLD_DECIDE_NOT_PERMITTED',
  /** The hold is about the person's own customer account. */
  HOLD_ERROR_CODES.own_customer,
] as const
export type HoldGateReason = (typeof HOLD_GATE_REASONS)[number]

export type HoldActionAnswer =
  | { allowed: true }
  | {
      allowed: false
      reason: HoldGateReason
      /** One short sentence for the person, in plain words. */
      message: string
    }

export type HoldActionGate = Record<HoldAction, HoldActionAnswer>

export interface HoldGateInput {
  /** The hold as it is now. */
  hold: { state: HoldState }
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer the hold is about. */
  customerUserId: string
}

const DECIDED_MESSAGES: Record<Exclude<HoldState, 'open'>, string> = {
  released: 'This hold was released already. A hold is decided once.',
  rejected: 'This hold was rejected already. A hold is decided once.',
}

/** The sentence for a reason, for a hold in the given state. */
export function holdGateMessage(
  reason: HoldGateReason,
  state: HoldState
): string {
  switch (reason) {
    case 'HOLD_DECIDED':
      return state === 'open'
        ? 'This hold was decided already. A hold is decided once.'
        : DECIDED_MESSAGES[state]
    case 'HOLD_DECIDE_NOT_PERMITTED':
      return 'Your role can look at holds but cannot decide them.'
    case 'HOLD_OWN_CUSTOMER':
      return 'This hold is about your own account. Someone else in ops has to decide it.'
  }
}

/**
 * For each action on a hold, whether this person may take it now.
 *
 * The rules, in order:
 *
 * 1. The hold is open. A decided hold stays as it is, whoever asks.
 * 2. The person holds the permission to decide holds.
 * 3. The person is not the customer the hold is about. Staff can be
 *    customers too, and nobody decides a review of their own money.
 *
 * Release and reject answer the same today. They are asked one by one,
 * so that a rule for one of them only, such as a limit on who may
 * release a large amount, has a place to go.
 */
export function holdActionGate(input: HoldGateInput): HoldActionGate {
  const answer = (): HoldActionAnswer => {
    const refuse = (reason: HoldGateReason): HoldActionAnswer => ({
      allowed: false,
      reason,
      message: holdGateMessage(reason, input.hold.state),
    })
    if (input.hold.state !== 'open') return refuse('HOLD_DECIDED')
    if (!input.permissions.includes(HOLD_DECIDE_PERMISSION)) {
      return refuse('HOLD_DECIDE_NOT_PERMITTED')
    }
    if (input.actorId === input.customerUserId) {
      return refuse('HOLD_OWN_CUSTOMER')
    }
    return { allowed: true }
  }

  return Object.fromEntries(
    HOLD_ACTIONS.map((action) => [action, answer()])
  ) as HoldActionGate
}
