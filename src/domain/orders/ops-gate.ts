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
import { ORDER_POLLING_MAX_AGE_MS } from './limits'
import {
  ORDER_ERROR_CODES,
  ORDER_STATES_AT_BROKER,
  type OrderState,
} from './order'

/**
 * What a person in ops may do with an order, and for each thing they
 * may not, why. One pure function answers it, and two places ask: the
 * server before it acts, and the ops screen, to show the button
 * disabled with the reason next to it (src/domain/ops/gate.ts).
 *
 * There is one action. An order the broker holds is asked about for
 * ORDER_POLLING_MAX_AGE_MS after it was placed. An order still open
 * then is left for a person, and the sweeper counts it as stuck. The
 * person can ask the broker to cancel it: what filled stands, and the
 * rest of the lock comes back. So can an order a dead event holds
 * back, at any age: the sweeper leaves it alone too. Before that the
 * sweeper is still at work, and the gate says how long it has left.
 */

/** What a person can do with an order. */
export const ORDER_OPS_ACTIONS = ['cancelAtBroker'] as const
export type OrderOpsAction = (typeof ORDER_OPS_ACTIONS)[number]

/** The permission that lets a person end an order at the broker. */
export const ORDER_RESOLVE_PERMISSION =
  'ops:orders:resolve' satisfies Permission

/** The codes the API refuses an ops action on an order with. */
export const ORDER_OPS_ERROR_CODES = {
  /** The broker does not hold the order yet: it is still `created`. */
  not_at_broker: 'ORDER_NOT_AT_BROKER',
  /** The sweeper still asks the broker about the order. */
  still_polled: 'ORDER_STILL_POLLED',
  /** The order belongs to the person who would act. */
  own_customer: 'ORDER_OWN_CUSTOMER',
} as const

/**
 * The codes the API answers with when the broker does not take the
 * cancel. Nothing is changed on this side either way.
 */
export const ORDER_BROKER_ERROR_CODES = {
  /** No answer, or an answer worth another try. Trying again is safe. */
  unavailable: 'ORDER_BROKER_UNAVAILABLE',
  /** The broker refused the cancel, and asking again will not help. */
  refused: 'ORDER_BROKER_REFUSED',
} as const

/**
 * Why the action is not open, as stable codes. They are checked in
 * this order, and the first that applies is the answer.
 */
export const ORDER_GATE_REASONS = [
  /** The order is filled, cancelled, rejected or expired. */
  ORDER_ERROR_CODES.not_open,
  ORDER_OPS_ERROR_CODES.not_at_broker,
  ORDER_OPS_ERROR_CODES.still_polled,
  /** The person's role does not let them end orders. */
  'ORDER_RESOLVE_NOT_PERMITTED',
  ORDER_OPS_ERROR_CODES.own_customer,
  /** In demo mode: it was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type OrderGateReason = (typeof ORDER_GATE_REASONS)[number]

export type OrderOpsAnswer = GateAnswer<OrderGateReason>

export type OrderOpsGate = Gate<OrderOpsAction, OrderGateReason>

/**
 * Why a person ends an order at the broker, from a fixed list. It is
 * stored in the audit row of the action, so it is a code, never free
 * text.
 */
export const ORDER_CANCEL_NOTES = [
  /** Two days on, the broker still has not said how the order ended. */
  'BROKER_NO_FINAL_ANSWER',
  /** The customer asked support to stop it. */
  'CUSTOMER_ASKED_SUPPORT',
  /** The broker said the order should be cancelled. */
  'BROKER_ADVISED_CANCEL',
] as const
export type OrderCancelNote = (typeof ORDER_CANCEL_NOTES)[number]

export const ORDER_CANCEL_NOTE_LABELS: Record<OrderCancelNote, string> = {
  BROKER_NO_FINAL_ANSWER: 'The broker gave no final answer',
  CUSTOMER_ASKED_SUPPORT: 'The customer asked support to end it',
  BROKER_ADVISED_CANCEL: 'The broker advised to cancel it',
}

export interface OrderGateInput {
  /** The order as it is now. */
  order: { state: OrderState; createdAt: Date }
  /**
   * Whether a dead outbox event holds the order back. The sweeper then
   * leaves it alone, so nothing asks the broker about it, whatever its
   * age.
   */
  deadEvent: boolean
  /** The app's clock: the one the sweeper decides with. */
  now: Date
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer the order belongs to. */
  customerUserId: string | null
  /**
   * In demo mode only: the journey the order was made in, and the
   * caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
}

const plural = (count: bigint, unit: string) =>
  `${count} ${unit}${count === 1n ? '' : 's'}`

/**
 * A stretch of time in words, rounded up to the minute and given in
 * its two largest units: "less than a minute", "5 minutes", "3 hours
 * 4 minutes", "1 day 2 hours". `ms` is a whole number of milliseconds,
 * as the difference of two times is. The sums are on bigints, so no
 * float rounds them.
 */
export function timeLeftText(ms: number): string {
  if (ms < 60_000) return 'less than a minute'
  const minutes = (BigInt(ms) + 59_999n) / 60_000n
  const days = minutes / 1440n
  const hours = (minutes % 1440n) / 60n
  const rest = minutes % 60n
  if (days > 0n) {
    return hours > 0n
      ? `${plural(days, 'day')} ${plural(hours, 'hour')}`
      : plural(days, 'day')
  }
  if (hours > 0n) {
    return rest > 0n
      ? `${plural(hours, 'hour')} ${plural(rest, 'minute')}`
      : plural(hours, 'hour')
  }
  return plural(rest, 'minute')
}

/** When the sweeper stops asking the broker about an order. */
export function orderPollingEndsAt(order: { createdAt: Date }): Date {
  return new Date(order.createdAt.getTime() + ORDER_POLLING_MAX_AGE_MS)
}

/**
 * Whether the sweeper has stopped asking about the order. The same
 * comparison as the sweeper's: an order placed at or before
 * `now - ORDER_POLLING_MAX_AGE_MS` is no longer polled.
 */
export function isPastOrderPolling(
  order: { createdAt: Date },
  now: Date
): boolean {
  return orderPollingEndsAt(order).getTime() <= now.getTime()
}

const ENDED_MESSAGES: Record<
  Exclude<OrderState, (typeof ORDER_STATES_AT_BROKER)[number] | 'created'>,
  string
> = {
  filled: 'This order filled. There is nothing left to cancel.',
  cancelled: 'This order was cancelled already.',
  rejected: 'The broker rejected this order. Nothing of it is open.',
  expired: 'This order expired. Nothing of it is open.',
}

/** The sentence for a reason, for an order in the given state. */
export function orderGateMessage(
  reason: OrderGateReason,
  input: Pick<OrderGateInput, 'order' | 'now'>
): string {
  const { state } = input.order
  switch (reason) {
    case 'ORDER_NOT_OPEN':
      return state in ENDED_MESSAGES
        ? ENDED_MESSAGES[state as keyof typeof ENDED_MESSAGES]
        : 'This order has ended.'
    case 'ORDER_NOT_AT_BROKER':
      return 'This order has not reached the broker yet. If its first event died, requeue it.'
    case 'ORDER_STILL_POLLED': {
      const left =
        orderPollingEndsAt(input.order).getTime() - input.now.getTime()
      return `The broker is still asked about this order. That stops in ${timeLeftText(left)}.`
    }
    case 'ORDER_RESOLVE_NOT_PERMITTED':
      return 'Your role can look at orders but cannot end them at the broker.'
    case 'ORDER_OWN_CUSTOMER':
      return 'This order is about your own account. Someone else in ops has to end it.'
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Morgan')
  }
}

/**
 * For each action on an order, whether this person may take it now.
 *
 * The rules, in order:
 *
 * 1. The order is open. One that has ended stays as it is.
 * 2. The broker holds it. An order still `created` has not reached the
 *    broker as far as this side knows, so there is nothing to cancel
 *    there: its first event is what a person looks at.
 * 3. The sweeper has stopped asking about it: it was placed
 *    ORDER_POLLING_MAX_AGE_MS ago or more, or a dead event holds it
 *    back. The cancel needs no event, since it goes to the broker in
 *    the request. Until then polling may still end the order, and the
 *    answer says how long that has left.
 * 4. The person holds the permission to end orders.
 * 5. The person is not the customer the order belongs to.
 * 6. In demo mode, the person's browser made the order, or the demo
 *    world did.
 */
export function orderOpsGate(input: OrderGateInput): OrderOpsGate {
  const message = (reason: OrderGateReason) => orderGateMessage(reason, input)
  const { state } = input.order

  return gateOf(ORDER_OPS_ACTIONS, () =>
    firstRefusal<OrderGateReason>([
      needsState(
        {
          state,
          accepted: ['created', ...ORDER_STATES_AT_BROKER] as OrderState[],
        },
        'ORDER_NOT_OPEN',
        message('ORDER_NOT_OPEN')
      ),
      needsState(
        { state, accepted: [...ORDER_STATES_AT_BROKER] as OrderState[] },
        'ORDER_NOT_AT_BROKER',
        message('ORDER_NOT_AT_BROKER')
      ),
      {
        passes: isPastOrderPolling(input.order, input.now) || input.deadEvent,
        reason: 'ORDER_STILL_POLLED',
        message: message('ORDER_STILL_POLLED'),
      },
      needsPermission(
        {
          permissions: input.permissions,
          permission: ORDER_RESOLVE_PERMISSION,
        },
        'ORDER_RESOLVE_NOT_PERMITTED',
        message('ORDER_RESOLVE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'ORDER_OWN_CUSTOMER',
        message('ORDER_OWN_CUSTOMER')
      ),
      needsSameTour(input.journey, 'Morgan'),
    ])
  )
}
