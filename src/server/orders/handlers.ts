import 'server-only'

import type { HandlerRegistry } from '~server/outbox/handlers'

import { ORDER_EVENTS } from './events'
import {
  cancelOrderAtBroker,
  endMarketOrder,
  endPausedOrder,
  pollOrder,
  submitOrder,
} from './progress'

/** Adds the handlers that move orders along to a registry. */
export function registerOrderHandlers(
  registry: HandlerRegistry
): HandlerRegistry {
  return registry
    .register(ORDER_EVENTS.created, submitOrder)
    .register(ORDER_EVENTS.poll, pollOrder)
    .register(ORDER_EVENTS.cancelRequested, cancelOrderAtBroker)
    .register(ORDER_EVENTS.timeEnded, endMarketOrder)
    .register(ORDER_EVENTS.accountPaused, endPausedOrder)
}
