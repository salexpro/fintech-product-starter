import 'server-only'

/** What the outbox and the transitions log call an order. */
export const ORDER_AGGREGATE = 'order'

/** The outbox events that move an order along. */
export const ORDER_EVENTS = {
  /** An order was placed: hand it to the broker. */
  created: 'order.created',
  /** Time has passed: ask the broker where the order stands. */
  poll: 'order.poll',
  /** The customer asked to cancel: tell the broker. */
  cancelRequested: 'order.cancel_requested',
  /** A market order is still open at the end of its time: cancel the rest. */
  timeEnded: 'order.time_ended',
  /** Staff froze the account: cancel what the broker holds of the order. */
  accountPaused: 'order.account_paused',
} as const

/** The name of the sweeper that asks about open orders. */
export const ORDER_SWEEPER = 'orders.poll'
