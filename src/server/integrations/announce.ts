import 'server-only'

import { and, arrayContains, eq, sql } from 'drizzle-orm'

import type { AssetCode } from '~domain/money/assets'
import {
  deliveryEvent,
  STATE_OF_EVENT,
  WEBHOOK_EVENT_TYPES,
  type WebhookEventType,
} from '~domain/integrations/webhooks'
import type { Tx } from '~server/db/client'
import {
  integrationEvents,
  transfers,
  webhookDeliveries,
  webhookEndpoints,
} from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import type { OutboxEvent } from '~server/outbox/handlers'

/**
 * Publishes what happened to a transfer: the handler of
 * `integrations.announce`, which a move appends (moveTransfer).
 *
 * 1. It takes one lock for every announcement, held to the commit. The
 *    event's `position` comes from a sequence, and a sequence hands out
 *    numbers in the order they are asked for, not the order they
 *    commit. Under the lock both orders are the same, so a system that
 *    pages through the events list never passes over one that commits
 *    late. The lock is held only by this short handler, never by a
 *    flow that moves money.
 * 2. It writes the event, once: a requeue finds it there.
 * 3. It makes a delivery for every active endpoint that asked for the
 *    type, each with its first try queued. A paused endpoint gets none:
 *    its system reads what it missed from the events list.
 */
const PUBLISH_LOCK = 'integration_events:publish'

function typeOf(payload: Record<string, unknown>): WebhookEventType {
  const { type } = payload
  if (!(WEBHOOK_EVENT_TYPES as readonly unknown[]).includes(type)) {
    throw new RangeError('An announcement names the type it tells')
  }
  return type as WebhookEventType
}

/**
 * When the move happened, on the app's clock, as moveTransfer wrote it.
 * An announcement appended before it did so is dated by its outbox row.
 */
function occurredAtOf(event: OutboxEvent): Date {
  const { occurredAt } = event.payload
  const at = typeof occurredAt === 'string' ? new Date(occurredAt) : null
  return at && !Number.isNaN(at.getTime()) ? at : event.createdAt
}

export async function announce(tx: Tx, event: OutboxEvent): Promise<void> {
  const type = typeOf(event.payload)
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${PUBLISH_LOCK}, 0))`
  )
  const [transfer] = await tx
    .select({
      id: transfers.id,
      customerId: transfers.customerId,
      amount: transfers.amount,
      asset: transfers.asset,
    })
    .from(transfers)
    .where(eq(transfers.id, event.aggregateId))
  if (!transfer) throw new Error('An announcement names a transfer that exists')

  const inserted = await tx
    .insert(integrationEvents)
    .values({
      id: event.eventId,
      type,
      transferId: transfer.id,
      customerId: transfer.customerId,
      state: STATE_OF_EVENT[type],
      amount: transfer.amount,
      asset: transfer.asset as AssetCode,
      // When the move happened, not when this runs
      occurredAt: occurredAtOf(event),
    })
    .onConflictDoNothing()
    .returning({ id: integrationEvents.id })
  if (inserted.length === 0) return

  const endpoints = await tx
    .select({ id: webhookEndpoints.id })
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.status, 'active'),
        arrayContains(webhookEndpoints.eventTypes, [type])
      )
    )
  const now = getRouteRuntime().now()
  for (const endpoint of endpoints) {
    const [delivery] = await tx
      .insert(webhookDeliveries)
      .values({
        endpointId: endpoint.id,
        eventId: event.eventId,
        sends: 1,
        nextAttemptAt: now,
        createdAt: now,
      })
      .returning({ id: webhookDeliveries.id })
    await append(tx, deliveryEvent(delivery.id, 1))
  }
}
