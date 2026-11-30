import type { TimelineDescription } from '../shared/timeline'
import {
  orderDisplayState,
  orderReasonCopy,
  type OrderSide,
  type OrderState,
} from './order'

/**
 * What a customer is told about one move of their order. A move this
 * does not know comes back null and is left out: an entry that is
 * missing is better than one that leaks.
 *
 * `submitted` and `partially_filled` are under way while they are the
 * latest move. The route that builds the list marks an earlier one
 * done.
 */
export function describeOrderMove(
  move: { toState: string; reason: string | null },
  order: { side: OrderSide }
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
  order: { side: OrderSide }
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
        description: 'Waiting for it to fill.',
        tone: 'current',
      }
    case 'partially_filled':
      return {
        title: 'Partly filled',
        description: 'The rest is still open.',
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
