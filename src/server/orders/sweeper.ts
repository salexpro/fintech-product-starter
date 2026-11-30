import 'server-only'

import { and, asc, eq, inArray, lte } from 'drizzle-orm'

import { ORDER_STATES_AT_BROKER } from '~domain/orders/order'
import { orderPollDelayMs } from '~domain/orders/polling'
import { withTx } from '~server/db/client'
import { orders } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { noUnfinishedEvent } from '~server/work/unfinished'

import { ORDER_AGGREGATE, ORDER_EVENTS, ORDER_SWEEPER } from './events'

/** Orders claimed per transaction. */
const BATCH = 20

/**
 * Asks about the orders the broker holds once their time comes.
 *
 * It does not call the broker itself. For each order that is due it
 * counts an attempt, sets when to ask next, and appends an `order.poll`
 * event keyed by the attempt number. The handler of that event asks
 * the broker under the order's lock, in order with the order's other
 * events, such as a cancel. A sweep is therefore short, and two sweeps
 * at once never take the same row: they claim with SKIP LOCKED.
 *
 * Which orders are due is decided with the app's clock, the one the
 * time to ask again was worked out from and the one the broker is
 * asked with. A test that moves that clock makes orders due with it.
 *
 * An order with an outbox event that is not done yet is left alone, so
 * a poll that keeps failing does not queue another behind it on every
 * run (noUnfinishedEvent).
 */
export const orderSweeper: Sweeper = {
  name: ORDER_SWEEPER,
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    let handled = 0
    while (!deadline.expired()) {
      const claimed = await withTx(db, async (tx) => {
        const due = await tx
          .select({ id: orders.id, attempt: orders.attempt })
          .from(orders)
          .where(
            and(
              inArray(orders.state, [...ORDER_STATES_AT_BROKER]),
              lte(orders.nextAttemptAt, now),
              // A poll or a cancel still queued holds the next one
              // back: leave the order until it is done
              noUnfinishedEvent(ORDER_AGGREGATE, orders.id)
            )
          )
          .orderBy(asc(orders.nextAttemptAt), asc(orders.id))
          .limit(BATCH)
          .for('update', { skipLocked: true })

        for (const row of due) {
          const attempt = row.attempt + 1
          await tx
            .update(orders)
            .set({
              attempt,
              nextAttemptAt: new Date(
                now.getTime() + orderPollDelayMs(attempt + 1)
              ),
            })
            .where(eq(orders.id, row.id))
          await append(tx, {
            aggregateType: ORDER_AGGREGATE,
            aggregateId: row.id,
            type: ORDER_EVENTS.poll,
            key: `attempt:${attempt}`,
            payload: { orderId: row.id, attempt },
          })
        }
        return due.length
      })
      handled += claimed
      if (claimed < BATCH) break
    }
    return { handled, stuck: 0 }
  },
}
