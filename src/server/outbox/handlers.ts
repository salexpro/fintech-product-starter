import 'server-only'

import { registerConversionHandlers } from '~server/conversions/handlers'
import type { Tx } from '~server/db/client'
import { registerOrderHandlers } from '~server/orders/handlers'

/** An event as its handler sees it. */
export interface OutboxEvent {
  /** Position in the outbox. Events of one aggregate arrive in this order. */
  id: bigint
  eventId: string
  aggregateType: string
  aggregateId: string
  type: string
  payload: Record<string, unknown>
  /** 1 on the first try. */
  attempt: number
  createdAt: Date
}

/**
 * Handles one event inside a transaction. Everything it writes through
 * `tx` commits together with the event being marked done, or not at all.
 *
 * Throw to fail the attempt: the event is retried later with a growing
 * wait, and marked dead after the last attempt.
 *
 * Keep it short and inside the database where possible. A handler that
 * calls a provider must make that call idempotent (send the event id as
 * the provider's idempotency key), because a crash after the call and
 * before the commit means the event is handled again.
 */
export type OutboxHandler = (tx: Tx, event: OutboxEvent) => Promise<void>

export interface HandlerRegistry {
  /** Adds the handler for an event type. One handler per type. */
  register(type: string, handler: OutboxHandler): HandlerRegistry
  get(type: string): OutboxHandler | undefined
  types(): string[]
}

export function createHandlerRegistry(): HandlerRegistry {
  const handlers = new Map<string, OutboxHandler>()
  const registry: HandlerRegistry = {
    register(type, handler) {
      if (handlers.has(type)) {
        throw new Error(`A handler for ${type} is already registered`)
      }
      handlers.set(type, handler)
      return registry
    },
    get: (type) => handlers.get(type),
    types: () => [...handlers.keys()],
  }
  return registry
}

/**
 * The handlers the app runs. Each feature registers its own here. The
 * one below does nothing and shows the shape; later versions add the
 * handlers that move transfers and orders along.
 */
export const outboxHandlers = createHandlerRegistry().register(
  'example.noop',
  async () => {}
)

// Orders: order.created, order.poll, order.cancel_requested
registerOrderHandlers(outboxHandlers)

// Conversions: conversion.created, conversion.poll
registerConversionHandlers(outboxHandlers)
