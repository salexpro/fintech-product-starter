import type { StatusPillStatus } from '@acme/ui'
import {
  ORDER_DISPLAY_LABELS,
  type OrderDisplayState,
} from '~domain/orders/order'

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
