import 'server-only'

import { askForFindings, openBusinessCase } from '~server/business/checks'
import { BUSINESS_APPLICATION_EVENTS } from '~server/business/events'
import { registerConversionHandlers } from '~server/conversions/handlers'
import type { Tx } from '~server/db/client'
import { registerIntegrationHandlers } from '~server/integrations/handlers'
import { askForResult, openCheck } from '~server/onboarding/checks'
import { APPLICATION_EVENTS } from '~server/onboarding/events'
import { registerOrderHandlers } from '~server/orders/handlers'
import { registerRecoveryHandlers } from '~server/recovery/handlers'
import { registerTransferHandlers } from '~server/transfers/handlers'

/** An event as its handler sees it. */
export interface OutboxEvent {
  /** Position in the outbox. Events of one aggregate arrive in this order. */
  id: bigint
  eventId: string
  aggregateType: string
  aggregateId: string
  type: string
  payload: Record<string, unknown>
  /** 1 on the first try. A requeue starts the count again. */
  attempt: number
  /**
   * How often a person put the event back after it died (requeueDead).
   * Above zero, tries before the last requeue ran too, so a provider
   * call may have gone out before this one.
   */
  requeues: number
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
 * calls a provider must make that call idempotent, because a crash after
 * the call and before the commit means the event is handled again.
 *
 * The provider's idempotency key comes from the record and the step,
 * through providerKey in src/server/providers (`payout:<transferId>`,
 * `mint:<conversionId>`), and never from the event id. A step can run
 * under more than one event: a requeue, or a parked record that resumes
 * under a fresh event. Each must reach the same outside record, and a
 * key taken from the event would make the provider act twice.
 */
export type OutboxHandler = (tx: Tx, event: OutboxEvent) => Promise<void>

/** How one type of event is retried, when it differs from the default. */
export interface HandlerOptions {
  /**
   * Handler runs before an event of this type is marked dead. The
   * default, DEFAULT_MAX_ATTEMPTS, keeps a failing event alive for an
   * hour or more. Set a number for a shorter or a longer window:
   * retryWindowMs in src/domain/outbox/backoff.ts says how long a
   * number gives.
   */
  maxAttempts?: number
  /**
   * Which drain runs it. `main`, the default, is the drain every run of
   * background work starts with. A handler that waits on a system
   * outside this one, such as a webhook to another company's server or a
   * mail, goes in a lane of its own, drained after the money's work, so the
   * money's events never queue behind it (OUTBOX_LANES). Its call still
   * holds its transaction open, so a slow one can delay the next run
   * by as long as the call may take (ADR 0015).
   */
  lane?: OutboxLane
}

/**
 * The drains of the outbox. `deliveries`, the webhooks and the mail, is
 * drained by the webhook sweeper with its share of a run, after the money's own work
 * (src/server/integrations/sweeper.ts).
 */
export const OUTBOX_LANES = ['main', 'deliveries'] as const
export type OutboxLane = (typeof OUTBOX_LANES)[number]

/** The lane a type was registered in. */
export const laneOf = (registry: HandlerRegistry, type: string): OutboxLane =>
  registry.optionsOf(type).lane ?? 'main'

export interface HandlerRegistry {
  /** Adds the handler for an event type. One handler per type. */
  register(
    type: string,
    handler: OutboxHandler,
    options?: HandlerOptions
  ): HandlerRegistry
  get(type: string): OutboxHandler | undefined
  /** What the type was registered with. Empty when nothing was given. */
  optionsOf(type: string): HandlerOptions
  types(): string[]
}

export function createHandlerRegistry(): HandlerRegistry {
  const handlers = new Map<string, OutboxHandler>()
  const settings = new Map<string, HandlerOptions>()
  const registry: HandlerRegistry = {
    register(type, handler, options = {}) {
      if (handlers.has(type)) {
        throw new Error(`A handler for ${type} is already registered`)
      }
      const { maxAttempts } = options
      if (
        maxAttempts !== undefined &&
        !(Number.isInteger(maxAttempts) && maxAttempts >= 1)
      ) {
        throw new RangeError(
          `${type}: maxAttempts is a whole number of at least 1`
        )
      }
      handlers.set(type, handler)
      settings.set(type, { ...options })
      return registry
    },
    get: (type) => handlers.get(type),
    optionsOf: (type) => settings.get(type) ?? {},
    types: () => [...handlers.keys()],
  }
  return registry
}

/**
 * The handlers the app runs. Each flow registers its own here, one line
 * per event type, next to its sweepers in src/server/work/sweepers.ts.
 * `example.noop` does nothing and shows the shape.
 */
export const outboxHandlers = createHandlerRegistry()
  .register('example.noop', async () => {})
  .register(APPLICATION_EVENTS.submitted, openCheck)
  .register(APPLICATION_EVENTS.checkDue, askForResult)
  .register(BUSINESS_APPLICATION_EVENTS.submitted, openBusinessCase)
  .register(BUSINESS_APPLICATION_EVENTS.checkDue, askForFindings)

// Orders: src/server/orders/handlers.ts
registerOrderHandlers(outboxHandlers)

// Conversions: conversion.created, conversion.poll
registerConversionHandlers(outboxHandlers)

// Deposits and withdrawals: src/server/transfers/handlers.ts
registerTransferHandlers(outboxHandlers)

// What other systems are told, and the webhooks that tell them:
// src/server/integrations/handlers.ts
registerIntegrationHandlers(outboxHandlers)

// The mail to somebody who wants back in, and to the owner of an account
// somebody got back into: src/server/recovery/handlers.ts
registerRecoveryHandlers(outboxHandlers)
