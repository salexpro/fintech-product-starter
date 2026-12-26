import 'server-only'

import { INTEGRATION_OUTBOX } from '~domain/integrations/webhooks'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import type { HandlerRegistry } from '~server/outbox/handlers'

import { announce } from './announce'
import { deliver } from './deliver'

/**
 * Adds this module's handlers to a registry. The try of a webhook waits
 * on another system, so it runs in a lane of its own, which the webhook
 * sweeper drains after the money's work (sweeper.ts). It reads its
 * maximum of attempts back from the registry, so it counts its try as
 * failed on the attempt the outbox really makes last.
 */
export function registerIntegrationHandlers(
  registry: HandlerRegistry
): HandlerRegistry {
  const { deliver: type } = INTEGRATION_OUTBOX
  return registry.register(INTEGRATION_OUTBOX.announce, announce).register(
    type,
    (tx, event) =>
      deliver(tx, event, {
        maxAttempts:
          registry.optionsOf(type).maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      }),
    { lane: 'deliveries' }
  )
}
