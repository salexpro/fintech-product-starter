import 'server-only'

import { and, eq } from 'drizzle-orm'

import type { AuditActorType } from '~domain/audit/types'
import { writeAudit } from '~server/audit/write'
import type { Executor } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'

/**
 * Puts a dead event back in the queue with a fresh set of attempts, and
 * records who did it. This also frees the later events of its aggregate,
 * which were waiting behind it. Returns false when the event is not dead.
 */
export async function requeueDead(
  db: Executor,
  input: {
    eventId: string
    actor: { type: AuditActorType; id: string }
    requestId?: string
  }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [event] = await tx
      .update(outboxEvents)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: new Date() })
      .where(
        and(
          eq(outboxEvents.eventId, input.eventId),
          eq(outboxEvents.status, 'dead')
        )
      )
      .returning()
    if (!event) return false

    await writeAudit(tx, {
      actor: input.actor,
      action: 'outbox.event.requeued',
      entity: { type: 'outbox_event', id: event.eventId },
      severity: 'medium',
      trigger: 'manual',
      requestId: input.requestId,
      before: { status: 'dead', lastError: event.lastError },
      after: { status: 'pending' },
    })
    return true
  })
}
