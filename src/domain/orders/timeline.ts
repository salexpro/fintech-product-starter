import type { TimelineDescription } from '../shared/timeline'
import { MARKET_ORDER_LIFETIME_MS } from './limits'
import {
  orderDisplayState,
  orderReasonCopy,
  type OrderSide,
  type OrderType,
  type OrderState,
} from './order'

/** What the words of a move depend on besides the move. */
interface OrderFacts {
  side: OrderSide
  /** Known for an order read from the table. A market order has an end. */
  type?: OrderType
  /** Whether the order is over: filled, cancelled, rejected or expired. */
  ended?: boolean
}

/**
 * What a customer is told about one move of their order. A move this
 * does not know comes back null and is left out: an entry that is
 * missing is better than one that leaks.
 *
 * `submitted` and `partially_filled` are under way while they are the
 * latest move. The route that builds the list marks an earlier one
 * done. Once the order has `ended`, those steps are told in the past:
 * nothing of it is open any more.
 */
export function describeOrderMove(
  move: { toState: string; reason: string | null },
  order: OrderFacts
): TimelineDescription | null {
  const words = wordsFor(move, order)
  if (words === null) return null
  // The state a customer is shown for the step: `created` and
  // `submitted` are both `open`. A request to cancel is not a move, so
  // the step shows the state it was in.
  const state = orderDisplayState({
    state: move.toState as OrderState,
    cancelRequested: false,
  })
  return { state, ...words }
}

function wordsFor(
  move: { toState: string; reason: string | null },
  order: OrderFacts
): Omit<TimelineDescription, 'state'> | null {
  switch (move.toState) {
    case 'created':
      return {
        title: 'Order placed',
        description:
          order.side === 'buy'
            ? 'The dollars for it are set aside.'
            : 'The shares for it are set aside.',
        tone: 'done',
      }
    case 'submitted':
      return {
        title: 'Sent to the broker',
        description: order.ended
          ? 'It waited at the broker to fill.'
          : 'Waiting for it to fill.',
        tone: 'current',
      }
    case 'partially_filled':
      return {
        title: 'Partly filled',
        description: order.ended
          ? 'Part of it filled.'
          : order.type === 'market'
            ? `The rest is still open. A market order is cancelled after ${MARKET_ORDER_LIFETIME_MS / 60_000} minutes if the rest does not fill.`
            : 'The rest is still open.',
        tone: 'current',
      }
    case 'filled':
      return { title: 'Filled', tone: 'done' }
    case 'cancelled':
      return {
        title: 'Cancelled',
        description: 'What was not filled is free again.',
        tone: 'done',
      }
    case 'rejected':
      return {
        title: 'Rejected',
        description:
          orderReasonCopy(move.reason) ?? 'The order could not be completed.',
        tone: 'failed',
      }
    case 'expired':
      return {
        title: 'Expired',
        description: 'What was not filled is free again.',
        tone: 'failed',
      }
    default:
      return null
  }
}
