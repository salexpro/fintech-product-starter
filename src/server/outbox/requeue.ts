import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import { writeAudit } from '~server/audit/write'
import type { Executor } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'

/**
 * Puts a dead event back in the queue with a fresh set of attempts, and
 * records who did it and why, at high severity: it changes what
 * background work does. This also frees the later events of its
 * aggregate, which were waiting behind it. Returns false when the event
 * is not dead.
 */
export async function requeueDead(
  db: Executor,
  input: {
    eventId: string
    actor: { type: AuditActorType; id: string }
    requestId?: string
    /** Why, as a code from a fixed list, such as OUTBOX_REQUEUE_NOTES. */
    note?: string
    /** `manual` for a script, the default. `api` from the ops console. */
    trigger?: AuditTrigger
  }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [event] = await tx
      .update(outboxEvents)
      // The database's clock, like the claim that compares against it.
      // The app's clock can run ahead, and the event would then not be
      // due yet for the next drain.
      .set({
        status: 'pending',
        attempts: 0,
        // The only place it goes up
        requeues: sql`${outboxEvents.requeues} + 1`,
        nextAttemptAt: sql`now()`,
      })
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
      severity: 'high',
      trigger: input.trigger ?? 'manual',
      requestId: input.requestId,
      before: { status: 'dead', lastError: event.lastError },
      after: {
        status: 'pending',
        ...(input.note !== undefined && { note: input.note }),
      },
    })
    return true
  })
}
