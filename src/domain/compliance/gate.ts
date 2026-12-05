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
 * server would refuse, and never hides what it would allow. The answer
 * has the shape every action of the console shares (src/domain/ops).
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
  /** In demo mode: the hold's transfer was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type HoldGateReason = (typeof HOLD_GATE_REASONS)[number]

export type HoldActionAnswer = GateAnswer<HoldGateReason>

export type HoldActionGate = Gate<HoldAction, HoldGateReason>

export interface HoldGateInput {
  /** The hold as it is now. */
  hold: { state: HoldState }
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer the hold is about. */
  customerUserId: string
  /**
   * In demo mode only: the journey of the hold's transfer, and the
   * caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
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
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Riley')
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
 * 4. In demo mode, the person's browser made the hold's transfer, or
 *    the demo world did.
 *
 * Release and reject answer the same today. They are asked one by one,
 * so that a rule for one of them only, such as a limit on who may
 * release a large amount, has a place to go.
 */
export function holdActionGate(input: HoldGateInput): HoldActionGate {
  const message = (reason: HoldGateReason) =>
    holdGateMessage(reason, input.hold.state)

  return gateOf(HOLD_ACTIONS, () =>
    firstRefusal<HoldGateReason>([
      needsState(
        { state: input.hold.state, accepted: ['open'] },
        'HOLD_DECIDED',
        message('HOLD_DECIDED')
      ),
      needsPermission(
        { permissions: input.permissions, permission: HOLD_DECIDE_PERMISSION },
        'HOLD_DECIDE_NOT_PERMITTED',
        message('HOLD_DECIDE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'HOLD_OWN_CUSTOMER',
        message('HOLD_OWN_CUSTOMER')
      ),
      needsSameTour(input.journey, 'Riley'),
    ])
  )
}
