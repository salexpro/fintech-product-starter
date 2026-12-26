import 'server-only'

import { and, asc, eq, inArray, lt, or } from 'drizzle-orm'

import type { InstrumentSymbol } from '~domain/money/assets'
import {
  orderGroupOf,
  orderStatesIn,
  type OrderGroup,
} from '~domain/orders/order'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { orderFills, orders } from '~server/db/schema'
import { decodeCursor, encodeCursor } from '~server/http/cursor'

export type Order = typeof orders.$inferSelect
export type OrderFill = typeof orderFills.$inferSelect

/**
 * The order with this id, locked until the transaction ends. Every
 * change to an order goes through here first, so two writers never
 * decide on the same copy.
 */
export async function lockOrder(
  tx: Tx,
  orderId: string
): Promise<Order | null> {
  const [row] = await tx
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .for('update')
  return row ?? null
}

/**
 * Whether an order ended with nothing filled: cancelled, rejected or
 * expired before any part went through. The place route asks it on a
 * replay, so an old "created" is never sent again for an order that
 * has since failed, and the customer is told to start again.
 *
 * An order that filled in part and then ended is not closed in this
 * sense. Telling the customer to start again with a new key would
 * invite a second buy of the part that went through, so its replay
 * answers with the order, whose fills the customer can then read.
 */
export async function isOrderClosed(
  db: Executor,
  orderId: string
): Promise<boolean> {
  const [row] = await db
    .select({ state: orders.state, filledQuantity: orders.filledQuantity })
    .from(orders)
    .where(eq(orders.id, orderId))
  return (
    row !== undefined &&
    orderGroupOf(row.state) === 'closed' &&
    row.filledQuantity === 0n
  )
}

/** The order with this id if it belongs to the customer, or null. */
export async function findCustomerOrder(
  db: Executor,
  customerId: string,
  orderId: string
): Promise<Order | null> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.customerId, customerId)))
  return row ?? null
}

/** The fills of an order, oldest first. */
export function fillsOf(db: Executor, orderId: string): Promise<OrderFill[]> {
  return db
    .select()
    .from(orderFills)
    .where(eq(orderFills.orderId, orderId))
    .orderBy(asc(orderFills.executedAt), asc(orderFills.id))
}

/**
 * Where a page of a list starts: the order it ended on, by time and id.
 * Sent to the client as an opaque string, so its form can change.
 */
export interface OrderCursor {
  createdAt: Date
  id: string
}

/**
 * The lists that page by the time a record was made. Each cursor names
 * its list, so one list refuses a cursor of the other.
 */
type TimeList = 'orders' | 'conversions'

/** The cursor for a page that ended on this order. See src/server/http/cursor.ts. */
export function encodeOrderCursor(
  cursor: OrderCursor,
  list: TimeList = 'orders'
): string {
  return encodeCursor({ at: cursor.createdAt, id: cursor.id }, list)
}

/** The cursor in the string, or null for one this server did not write. */
export function decodeOrderCursor(
  text: string,
  list: TimeList = 'orders'
): OrderCursor | null {
  const cursor = decodeCursor(text, list)
  return cursor && { createdAt: cursor.at, id: cursor.id }
}

export interface ListOrdersInput {
  customerId: string
  /** Only the orders of one group. All of them when absent. */
  group?: OrderGroup
  /** Only the orders of one instrument. */
  symbol?: InstrumentSymbol
  /** Where the previous page ended. */
  after?: OrderCursor | null
  limit: number
}

/**
 * A page of a customer's orders, newest first, and where the next page
 * starts. Paged by key, not by offset, so an order placed while the
 * customer reads the list does not shift a page or show twice.
 *
 * The key holds `created_at` as a JavaScript date, which keeps
 * milliseconds. placeOrder writes the time from the app's clock, which
 * has no finer part, so the key and the column compare exactly.
 */
export async function listCustomerOrders(
  db: Executor,
  input: ListOrdersInput
): Promise<{ orders: Order[]; next: OrderCursor | null }> {
  const { after } = input
  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.customerId, input.customerId),
        input.group
          ? inArray(orders.state, orderStatesIn(input.group))
          : undefined,
        input.symbol ? eq(orders.symbol, input.symbol) : undefined,
        after
          ? or(
              lt(orders.createdAt, after.createdAt),
              and(
                eq(orders.createdAt, after.createdAt),
                lt(orders.id, after.id)
              )
            )
          : undefined
      )
    )
    .orderBy(...newestFirst(orders.createdAt, orders.id))
    // One more than asked, to learn whether there is a next page
    .limit(input.limit + 1)

  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    orders: page,
    next:
      rows.length > input.limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  }
}
