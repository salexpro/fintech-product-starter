import { defineStateMachine } from '../shared/state-machine'
import { MARKET_ORDER_LIFETIME_MS } from './limits'

/**
 * An order to buy or sell shares, and the states it moves through.
 *
 * An order is open until the broker says otherwise. Nothing here, and
 * nothing in the interface, treats an order as filled before a fill has
 * been posted to the ledger.
 */
export const ORDER_SIDES = ['buy', 'sell'] as const
export type OrderSide = (typeof ORDER_SIDES)[number]

export const ORDER_TYPES = [
  /** At the price the market gives, within a stated buffer. */
  'market',
  /** At the customer's price or better, until it expires. */
  'limit',
] as const
export type OrderType = (typeof ORDER_TYPES)[number]

export const ORDER_STATES = [
  /** Accepted here. The dollars or shares it needs are locked. */
  'created',
  /** Handed to the broker, and waiting for it. */
  'submitted',
  /** Part of it has filled. The rest is still at the broker. */
  'partially_filled',
  /** All of it has filled. */
  'filled',
  /**
   * Stopped at the customer's request, or at the end of a market
   * order's time. A part may have filled first.
   */
  'cancelled',
  /** The broker refused it. Nothing filled. */
  'rejected',
  /** Its time ran out. A part may have filled first. */
  'expired',
] as const
export type OrderState = (typeof ORDER_STATES)[number]

/**
 * The moves an order can make.
 *
 * - `created` leaves only through the broker: accepted or refused.
 * - `partially_filled` lists itself, for a second partial fill.
 * - A partly filled order is never rejected: the broker refuses an
 *   order whole, before it fills any of it.
 */
export const orderMachine = defineStateMachine({
  name: 'order',
  states: ORDER_STATES,
  initial: 'created',
  transitions: {
    created: ['submitted', 'rejected'],
    submitted: [
      'partially_filled',
      'filled',
      'cancelled',
      'rejected',
      'expired',
    ],
    partially_filled: ['partially_filled', 'filled', 'cancelled', 'expired'],
  },
  terminal: ['filled', 'cancelled', 'rejected', 'expired'],
})

export function isOrderState(value: unknown): value is OrderState {
  return orderMachine.isState(value)
}

/** Whether an order in this state will never change again. */
export function isOrderFinal(state: OrderState): boolean {
  return orderMachine.isTerminal(state)
}

/**
 * The states in three groups, for lists and filters. Seven states are
 * too many for a tab bar, and a customer asks one of three things:
 * what is still working, what went through, and what did not.
 */
export const ORDER_GROUPS = [
  /** Still working: it can fill, be cancelled or expire. */
  'open',
  /** Went through, all of it. */
  'done',
  /** Ended without filling all of it. */
  'closed',
] as const
export type OrderGroup = (typeof ORDER_GROUPS)[number]

const GROUP_OF: Record<OrderState, OrderGroup> = {
  created: 'open',
  submitted: 'open',
  partially_filled: 'open',
  filled: 'done',
  cancelled: 'closed',
  rejected: 'closed',
  expired: 'closed',
}

export function orderGroupOf(state: OrderState): OrderGroup {
  return GROUP_OF[state]
}

/** The states of a group, for a query that filters by it. */
export function orderStatesIn(group: OrderGroup): OrderState[] {
  return ORDER_STATES.filter((state) => GROUP_OF[state] === group)
}

/** The states in which the broker holds the order and may fill it. */
export const ORDER_STATES_AT_BROKER = [
  'submitted',
  'partially_filled',
] as const satisfies readonly OrderState[]

/**
 * What a customer is told about an order: a short fixed list, worked
 * out from the state and from whether they asked to cancel.
 *
 * `created` and `submitted` are one thing to a customer: the order is
 * open. And an order they asked to cancel is `cancelling` until the
 * broker has answered, because a fill can still arrive first.
 */
export const ORDER_DISPLAY_STATES = [
  'open',
  'partially_filled',
  'cancelling',
  'filled',
  'cancelled',
  'rejected',
  'expired',
] as const
export type OrderDisplayState = (typeof ORDER_DISPLAY_STATES)[number]

export function orderDisplayState(order: {
  state: OrderState
  cancelRequested: boolean
}): OrderDisplayState {
  switch (order.state) {
    case 'created':
    case 'submitted':
      return order.cancelRequested ? 'cancelling' : 'open'
    case 'partially_filled':
      return order.cancelRequested ? 'cancelling' : 'partially_filled'
    default:
      return order.state
  }
}

export const ORDER_DISPLAY_LABELS: Record<OrderDisplayState, string> = {
  open: 'Open',
  partially_filled: 'Partly filled',
  cancelling: 'Cancelling',
  filled: 'Filled',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
  expired: 'Expired',
}

/**
 * Why an order ended without filling, as stable codes. They are stored
 * with the order and in the transitions log, both under a CHECK that
 * takes only reason codes. A reason from the broker is one of these
 * before it is stored (orderReasonFromProvider).
 */
export const ORDER_REASONS = {
  /** The broker refused the order. */
  broker_rejected: 'BROKER_REJECTED',
  /** The price left the buffer before a market order could fill. */
  price_moved: 'PRICE_MOVED',
  /** The customer asked to cancel. */
  cancelled_by_customer: 'CANCELLED_BY_CUSTOMER',
  /** A limit order reached the end of its life. */
  time_expired: 'TIME_EXPIRED',
  /** A market order was still open at the end of its time: the rest was cancelled. */
  market_time_ended: 'MARKET_TIME_ENDED',
  /** Staff froze the account while the order was open. */
  account_paused: 'ACCOUNT_PAUSED',
} as const
export type OrderReason = (typeof ORDER_REASONS)[keyof typeof ORDER_REASONS]

const MARKET_MINUTES = MARKET_ORDER_LIFETIME_MS / 60_000

/**
 * The sentence for each reason, with nothing filled and with a part
 * filled, so the reason never contradicts the fills shown under it.
 * A rejection never has fills: the broker refuses an order whole.
 */
const REASON_COPY: Record<OrderReason, { none: string; part: string }> = {
  BROKER_REJECTED: {
    none: 'The broker did not accept this order.',
    part: 'The broker did not accept this order.',
  },
  PRICE_MOVED: {
    none: 'The price moved too far before the order could fill, so the broker turned it down.',
    part: 'The price moved too far before the order could fill, so the broker turned it down.',
  },
  CANCELLED_BY_CUSTOMER: {
    none: 'You cancelled this order.',
    part: 'You cancelled this order after part of it filled.',
  },
  TIME_EXPIRED: {
    none: 'The order reached the end of its time without filling.',
    part: 'The order reached the end of its time. The part that filled stands, and the rest did not fill.',
  },
  MARKET_TIME_ENDED: {
    none: `The order did not fill within ${MARKET_MINUTES} minutes, so it was cancelled.`,
    part: `The order was still open ${MARKET_MINUTES} minutes after it was placed, so the rest of it was cancelled.`,
  },
  ACCOUNT_PAUSED: {
    none: 'Your account was paused, so this order was stopped.',
    part: 'Your account was paused, so the rest of this order was cancelled.',
  },
}

/**
 * A sentence for a reason code. Never the code itself. `filled` says
 * whether part of the order filled before it ended.
 */
export function orderReasonCopy(
  reason: string | null,
  { filled = false }: { filled?: boolean } = {}
): string | null {
  if (reason === null) return null
  if (!Object.hasOwn(REASON_COPY, reason)) {
    return 'The order could not be completed.'
  }
  const copy = REASON_COPY[reason as OrderReason]
  return filled ? copy.part : copy.none
}

/** The most of a provider's own words kept with a move. */
const PROVIDER_REASON_MAX = 200

/**
 * A reason the broker gave, as one of ours. The broker's port says a
 * reason is a code, but nothing makes a real broker keep to that: it
 * can send free text or its own format, such as "R-17 price limit".
 * Stored as it came, that fails the CHECK on the reason columns, the
 * transaction aborts, and the order freezes.
 *
 * A reason of ours is kept. Anything else becomes `fallback`, and the
 * broker's words come back as `providerReason`, for the transition's
 * detail, where a person can read them.
 */
export function orderReasonFromProvider<Fallback extends OrderReason | null>(
  raw: string | null | undefined,
  fallback: Fallback
): { code: OrderReason | Fallback; providerReason: string | null } {
  if (raw && Object.values(ORDER_REASONS).includes(raw as OrderReason)) {
    return { code: raw as OrderReason, providerReason: null }
  }
  return {
    code: fallback,
    providerReason: raw ? raw.slice(0, PROVIDER_REASON_MAX) : null,
  }
}

/** The codes the API answers with when it refuses something about an order. */
export const ORDER_ERROR_CODES = {
  /** A buy needs more dollars than are available. */
  insufficient_funds: 'ORDER_INSUFFICIENT_FUNDS',
  /** A sell needs more shares than are available. */
  insufficient_shares: 'ORDER_INSUFFICIENT_SHARES',
  /** The order is already filled, cancelled, rejected or expired. */
  not_open: 'ORDER_NOT_OPEN',
} as const
export type OrderErrorCode =
  (typeof ORDER_ERROR_CODES)[keyof typeof ORDER_ERROR_CODES]
