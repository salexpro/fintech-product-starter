import 'server-only'

import { and, asc, eq, gt, inArray, lte, or, sql, type SQL } from 'drizzle-orm'

import {
  MARKET_ORDER_LIFETIME_MS,
  ORDER_POLLING_MAX_AGE_MS,
} from '~domain/orders/limits'
import { ORDER_STATES_AT_BROKER } from '~domain/orders/order'
import { orderPollDelayMs } from '~domain/orders/polling'
import type { Executor } from '~server/db/client'
import { withTx } from '~server/db/client'
import { orders } from '~server/db/schema'
import { notOwnedBy } from '~server/ops/own-records'
import { append } from '~server/outbox/append'
import { deadlineAfter } from '~server/work/budget'
import type { Sweeper } from '~server/work/sweepers'
import { hasDeadEvent, noUnfinishedEvent } from '~server/work/unfinished'

import { ORDER_AGGREGATE, ORDER_EVENTS, ORDER_SWEEPER } from './events'

/** Orders claimed per transaction. */
const BATCH = 20

const atBroker = inArray(orders.state, [...ORDER_STATES_AT_BROKER])

/**
 * The condition "the sweeper leaves this order for a person", for the
 * WHERE of a query on `orders`:
 *
 * - placed longer ago than ORDER_POLLING_MAX_AGE_MS, which are no
 *   longer polled;
 * - past their end (orderEndsAt) and held back by a dead outbox event,
 *   so nothing can stop them at the broker until a person requeues the
 *   event.
 *
 * One whose event is only waiting for its turn, or for its next try, is
 * not in it: the outbox handles that by itself, and ends the order then.
 * The sweeper counts these under `stuck` on every run, and the ops list
 * of stuck orders and the console's home show the same rows
 * (countStuckOrders).
 */
export function stuckOrders(now: Date): SQL {
  const marketEnded = new Date(now.getTime() - MARKET_ORDER_LIFETIME_MS)
  const tooOld = new Date(now.getTime() - ORDER_POLLING_MAX_AGE_MS)
  return and(
    atBroker,
    or(
      lte(orders.createdAt, tooOld),
      and(
        hasDeadEvent(ORDER_AGGREGATE, orders.id),
        or(
          and(eq(orders.type, 'market'), lte(orders.createdAt, marketEnded)),
          and(eq(orders.type, 'limit'), lte(orders.expiresAt, now))
        )
      )
    )
  )!
}

/**
 * The orders the sweeper leaves for a person (stuckOrders), counted.
 * The sweeper counts every one. With a `viewerId` their own orders are
 * left out, as the console's home and its list leave them out: the test of
 * the overview holds the number of the home against this one.
 */
export async function countStuckOrders(
  db: Executor,
  now: Date,
  viewerId?: string
): Promise<number> {
  const [{ stuck }] = await db
    .select({ stuck: sql<number>`count(*)::int` })
    .from(orders)
    .where(
      viewerId === undefined
        ? stuckOrders(now)
        : and(stuckOrders(now), notOwnedBy(viewerId, orders.customerId))
    )
  return stuck
}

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
 *
 * It keeps the ends of orders too, here and not only in a handler, so
 * they hold while the outbox is blocked:
 *
 * - A market order still open MARKET_ORDER_LIFETIME_MS after it was
 *   placed gets one `order.time_ended` event instead of a poll, whose
 *   handler asks the broker to cancel the rest. If that event has run
 *   and the order is somehow still open, polling goes on.
 * - An order placed longer ago than ORDER_POLLING_MAX_AGE_MS is no
 *   longer polled.
 *
 * What it has to leave is counted under `stuck` (countStuckOrders).
 */
export const orderSweeper: Sweeper = {
  name: ORDER_SWEEPER,
  async run(db, { now, budgetMs }) {
    const deadline = deadlineAfter(budgetMs)
    const stuck = await countStuckOrders(db, now)
    const marketEnded = new Date(now.getTime() - MARKET_ORDER_LIFETIME_MS)
    const tooOld = new Date(now.getTime() - ORDER_POLLING_MAX_AGE_MS)
    let handled = 0
    while (!deadline.expired()) {
      const claimed = await withTx(db, async (tx) => {
        const due = await tx
          .select({
            id: orders.id,
            type: orders.type,
            createdAt: orders.createdAt,
            attempt: orders.attempt,
          })
          .from(orders)
          .where(
            and(
              atBroker,
              lte(orders.nextAttemptAt, now),
              // Too old to poll: left for a person
              gt(orders.createdAt, tooOld),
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
          if (row.type === 'market' && row.createdAt <= marketEnded) {
            // Once per order: the same key appends nothing the second time
            const { appended } = await append(tx, {
              aggregateType: ORDER_AGGREGATE,
              aggregateId: row.id,
              type: ORDER_EVENTS.timeEnded,
              key: 'time_ended',
              payload: { orderId: row.id },
            })
            if (appended) continue
          }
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
    return { handled, stuck }
  },
}
