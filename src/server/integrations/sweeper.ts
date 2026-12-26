import 'server-only'

import { and, asc, eq, lte, sql } from 'drizzle-orm'

import {
  DELIVERY_AGGREGATE,
  deliveryEvent,
} from '~domain/integrations/webhooks'
import { withTx } from '~server/db/client'
import { webhookDeliveries, webhookEndpoints } from '~server/db/schema'
import { drain } from '~server/outbox/drain'
import { append } from '~server/outbox/append'
import { outboxHandlers } from '~server/outbox/handlers'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

const BATCH = 20

/**
 * Webhooks, after the money's own work:
 *
 * 1. Queues the next try of each delivery that is due, the way the
 *    other sweepers queue a poll: one outbox event keyed by its send,
 *    for an active endpoint, and only while no try of it is queued.
 * 2. Drains the outbox's `deliveries` lane with what is left of its
 *    share of the run, after the money's own events. A call still
 *    holds its transaction for up to its deadline, so a slow endpoint
 *    delays the webhooks behind it in the lane, and the next run of
 *    background work in this process (ADR 0015).
 *
 * It is the last sweeper, so it gets what the others left. The
 * emergency stop and the switch of `integrations.deliver` stop it as
 * they stop the rest.
 */
export const webhookSweeper: Sweeper = {
  name: 'webhooks.deliver',
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0
    while (!deadline.expired()) {
      const queued = await withTx(db, async (tx) => {
        const due = await tx
          .select({ id: webhookDeliveries.id, sends: webhookDeliveries.sends })
          .from(webhookDeliveries)
          .innerJoin(
            webhookEndpoints,
            eq(webhookEndpoints.id, webhookDeliveries.endpointId)
          )
          .where(
            and(
              eq(webhookDeliveries.state, 'waiting'),
              lte(webhookDeliveries.nextAttemptAt, now),
              eq(webhookEndpoints.status, 'active'),
              noUnfinishedEvent(DELIVERY_AGGREGATE, webhookDeliveries.id)
            )
          )
          .orderBy(
            asc(webhookDeliveries.nextAttemptAt),
            asc(webhookDeliveries.id)
          )
          .limit(BATCH)
          .for('update', { of: webhookDeliveries, skipLocked: true })
        for (const row of due) {
          const send = row.sends + 1
          await tx
            .update(webhookDeliveries)
            .set({ sends: sql`${webhookDeliveries.sends} + 1` })
            .where(eq(webhookDeliveries.id, row.id))
          await append(tx, deliveryEvent(row.id, send))
        }
        return due.length
      })
      handled += queued
      if (queued < BATCH) break
    }

    if (deadline.expired()) return { handled }
    const sent = await drain(db, {
      budgetMs: deadline.remainingMs(),
      batchSize: BATCH,
      workerId: `webhooks:${crypto.randomUUID()}`,
      handlers: outboxHandlers,
      lane: 'deliveries',
    })
    return { handled: handled + sent.done + sent.retried + sent.dead }
  },
}
