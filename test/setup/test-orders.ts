import { and, eq } from 'drizzle-orm'

import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { priceBand } from '~domain/market/walk'
import { buyLockFor, ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { requestConversion } from '~server/conversions/create'
import { submitConversion } from '~server/conversions/progress'
import type { Conversion } from '~server/conversions/store'
import { withTx } from '~server/db/client'
import { conversions, orders, outboxEvents } from '~server/db/schema'
import { placeOrder } from '~server/orders/place'
import { submitOrder } from '~server/orders/progress'
import type { Order } from '~server/orders/store'

import { createTestCustomer, fundTestCustomer } from './test-customer'
import type { TestDb } from './test-db'

/**
 * Orders and conversions in the states the ops console works with,
 * made through the flows themselves: placed or requested, then handed
 * to the provider by the handler of their first event, under the route
 * runtime's clock and providers.
 *
 * Neither is polled afterwards. With `stuck` (the default) the record
 * is then moved past its polling age by hand, so the sweeper leaves it
 * for a person, as one the broker or the issuer never answered.
 */

const SHARE = 1_000_000n

/** The first event of a record, as the outbox would hand it over. */
async function firstEvent(
  t: TestDb,
  aggregateType: string,
  aggregateId: string
) {
  const [row] = await t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        eq(outboxEvents.aggregateId, aggregateId)
      )
    )
    .orderBy(outboxEvents.id)
    .limit(1)
  return {
    id: row.id,
    eventId: row.eventId,
    aggregateType,
    aggregateId,
    type: row.type,
    payload: row.payload,
    attempt: 1,
    requeues: 0,
    createdAt: row.createdAt,
  }
}

/** Marks the first event done, as the drain does once its handler ran. */
async function markDone(t: TestDb, eventId: string) {
  await t.db
    .update(outboxEvents)
    .set({ status: 'done', processedAt: new Date() })
    .where(eq(outboxEvents.eventId, eventId))
}

export interface TestOrderOptions {
  /** The app's clock when it is placed. */
  now: Date
  /** The customer. A new one with enough dollars by default. */
  customerId?: string
  /**
   * `never` for a limit below every price the market walk reaches, so
   * the broker holds it until it is cancelled. `fills` for one at the
   * top of the walk, which the broker fills once its delay has passed.
   */
  price?: 'never' | 'fills'
  /** Past the polling age, so the sweeper leaves it. True by default. */
  stuck?: boolean
}

/** A limit buy of one NOVA share, at the broker. */
export async function placeTestOrder(
  t: TestDb,
  options: TestOrderOptions
): Promise<Order> {
  const band = priceBand('NOVA')
  const limitPrice = options.price === 'fills' ? band.high : band.low - 1n
  let customerId = options.customerId
  if (!customerId) {
    customerId = (await createTestCustomer(t)).id
  }
  await fundTestCustomer(
    t,
    customerId,
    buyLockFor({ symbol: 'NOVA', quantity: SHARE, price: limitPrice })
  )
  const placed = await withTx(t.db, (tx) =>
    placeOrder(tx, {
      customerId: customerId!,
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: SHARE,
      limitPrice,
      now: options.now,
      actor: { type: 'system' },
      trigger: 'manual',
    })
  )
  const event = await firstEvent(t, 'order', placed.id)
  await withTx(t.db, (tx) => submitOrder(tx, event))
  await markDone(t, event.eventId)
  if (options.stuck ?? true) {
    await t.db
      .update(orders)
      .set({
        createdAt: new Date(
          options.now.getTime() - ORDER_POLLING_MAX_AGE_MS - 60_000
        ),
      })
      .where(eq(orders.id, placed.id))
  }
  const [order] = await t.db
    .select()
    .from(orders)
    .where(eq(orders.id, placed.id))
  return order
}

export interface TestConversionOptions {
  /** The app's clock when it is requested. */
  now: Date
  /** The customer. A new one with enough dollars by default. */
  customerId?: string
  /** Past the day of polling, so the sweeper leaves it. True by default. */
  stuck?: boolean
}

/** A mint of $250.00, taken by the issuer. */
export async function submitTestConversion(
  t: TestDb,
  options: TestConversionOptions
): Promise<Conversion> {
  const usdAmount = 250_00n
  let customerId = options.customerId
  if (!customerId) {
    customerId = (await createTestCustomer(t)).id
  }
  await fundTestCustomer(t, customerId, usdAmount)
  const requested = await withTx(t.db, (tx) =>
    requestConversion(tx, {
      customerId: customerId!,
      direction: 'mint',
      usdAmount,
      now: options.now,
      actor: { type: 'system' },
      trigger: 'manual',
    })
  )
  const event = await firstEvent(t, 'conversion', requested.id)
  await withTx(t.db, (tx) => submitConversion(tx, event))
  await markDone(t, event.eventId)
  if (options.stuck ?? true) {
    await t.db
      .update(conversions)
      .set({
        pollingSince: new Date(
          options.now.getTime() - CONVERSION_POLLING_MAX_AGE_MS - 60_000
        ),
      })
      .where(eq(conversions.id, requested.id))
  }
  const [conversion] = await t.db
    .select()
    .from(conversions)
    .where(eq(conversions.id, requested.id))
  return conversion
}
