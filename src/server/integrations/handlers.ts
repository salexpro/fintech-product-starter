import 'server-only'

import { INTEGRATION_OUTBOX } from '~domain/integrations/webhooks'
import type { HandlerRegistry } from '~server/outbox/handlers'

import { announce } from './announce'
import { deliver } from './deliver'

/**
 * Adds this module's handlers to a registry. The try of a webhook waits
 * on another system, so it runs in a lane of its own, which the webhook
 * sweeper drains after the money's work (sweeper.ts).
 */
export function registerIntegrationHandlers(
  registry: HandlerRegistry
): HandlerRegistry {
  return registry
    .register(INTEGRATION_OUTBOX.announce, announce)
    .register(INTEGRATION_OUTBOX.deliver, deliver, { lane: 'deliveries' })
}
