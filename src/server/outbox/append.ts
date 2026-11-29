import 'server-only'

import { isEventType, type OutboxEventInput } from '~domain/outbox/events'
import { redact } from '~domain/audit/redact'
import type { Executor } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'

import { eventIdFor } from './event-id'

export interface AppendResult {
  eventId: string
  /** False when this event was already in the outbox. */
  appended: boolean
}

/**
 * Adds an event to the outbox. Call it with the transaction that makes
 * the change: the event then exists if and only if the change committed,
 * with no window where one is saved and the other is lost.
 *
 * Appending the same event again (same aggregate, type and key) is a
 * no-op, so a retried request cannot queue the work twice.
 */
export async function append(
  db: Executor,
  event: OutboxEventInput
): Promise<AppendResult> {
  if (!isEventType(event.type)) {
    throw new RangeError(
      'An event type is dotted lowercase words, such as transfer.created'
    )
  }
  if (!event.aggregateType || !event.aggregateId || !event.key) {
    throw new RangeError('An event needs an aggregate type, id and key')
  }

  const eventId = eventIdFor(event)
  const inserted = await db
    .insert(outboxEvents)
    .values({
      eventId,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      type: event.type,
      // The same cleaning as audit rows: no secrets, and bigint and Date
      // become strings that JSON can hold.
      payload: redact(event.payload ?? {}) as Record<string, unknown>,
    })
    .onConflictDoNothing({ target: outboxEvents.eventId })
    .returning({ id: outboxEvents.id })

  return { eventId, appended: inserted.length > 0 }
}
