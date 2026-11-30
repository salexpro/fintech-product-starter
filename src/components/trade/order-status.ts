import type { StatusPillStatus } from '@acme/ui'
import { SHARE_SCALE } from '~domain/money/assets'
import {
  ORDER_DISPLAY_LABELS,
  type OrderDisplayState,
} from '~domain/orders/order'

import { readDecimal } from './order-facts'
import type { ApiOrder } from './types'

/** How each state an order is shown in looks as a status pill. */
const PILL_OF: Record<OrderDisplayState, StatusPillStatus> = {
  open: 'processing',
  partially_filled: 'processing',
  cancelling: 'pending',
  filled: 'settled',
  cancelled: 'cancelled',
  rejected: 'failed',
  expired: 'cancelled',
}

export function orderPill(state: OrderDisplayState): {
  status: StatusPillStatus
  label: string
} {
  return { status: PILL_OF[state], label: ORDER_DISPLAY_LABELS[state] }
}

/**
 * The sentence under the title of an order. It follows the fills: an
 * order with a fill never says it is waiting for one, and an order
 * that ended says why in the server's words, which know the fills too.
 */
export function orderStatusText(
  order: Pick<
    ApiOrder,
    'group' | 'state' | 'cancelRequested' | 'reason' | 'filledQuantity'
  >
): string {
  const filled = (readDecimal(order.filledQuantity, SHARE_SCALE) ?? 0n) > 0n
  if (order.group === 'open') {
    if (order.cancelRequested) {
      return 'Asked to cancel. The broker may still fill some of it first.'
    }
    return filled
      ? 'Part of it has filled. The rest is still open at the broker.'
      : 'Open. Nothing has filled yet.'
  }
  if (order.state === 'filled') return 'Filled in full.'
  return order.reason ?? 'This order has ended.'
}
