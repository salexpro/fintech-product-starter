import 'server-only'

import type { HandlerRegistry } from '~server/outbox/handlers'

import { CONVERSION_EVENTS } from './events'
import { pollConversion, submitConversion } from './progress'

/** Adds the handlers that move conversions along to a registry. */
export function registerConversionHandlers(
  registry: HandlerRegistry
): HandlerRegistry {
  return registry
    .register(CONVERSION_EVENTS.created, submitConversion)
    .register(CONVERSION_EVENTS.poll, pollConversion)
}
