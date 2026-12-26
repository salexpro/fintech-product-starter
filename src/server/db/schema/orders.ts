import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import type { InstrumentSymbol } from '../../../domain/money/assets'
import {
  ORDER_SIDES,
  ORDER_STATES,
  ORDER_STATES_AT_BROKER,
  ORDER_TYPES,
  type OrderSide,
  type OrderState,
  type OrderType,
} from '../../../domain/orders/order'
import { REASON_CODE_SQL_PATTERN } from '../../../domain/shared/reason-code'
import { instruments } from './assets'
import { minorUnits, oneOf, rowVersion, timestamptz } from './columns'
import { customers } from './customers'

/**
 * One row per order to buy or sell shares. The dollars or shares an
 * order needs are locked in the ledger in the transaction that inserts
 * the row, and each fill is a row in `order_fills` with a journal of
 * its own.
 *
 * Quantities are share units and prices are at the instrument's price
 * scale. Amounts are cents. All of them are bigints (ADR 0003).
 */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    symbol: text('symbol')
      .$type<InstrumentSymbol>()
      .notNull()
      .references(() => instruments.symbol),
    side: text('side').$type<OrderSide>().notNull(),
    type: text('type').$type<OrderType>().notNull(),
    /** Share units asked for. */
    quantity: minorUnits('quantity').notNull(),
    /** The customer's price. Set for a limit order, and only for one. */
    limitPrice: minorUnits('limit_price'),
    /** The quote when the order was placed. */
    quotePrice: minorUnits('quote_price').notNull(),
    /**
     * The worst price the order may fill at: its limit, or the quote
     * moved by the buffer for a market order. The broker is told it,
     * and a buy locks what it would cost at this price.
     */
    worstPrice: minorUnits('worst_price').notNull(),
    state: text('state').$type<OrderState>().notNull().default('created'),
    /** Share units filled so far. */
    filledQuantity: minorUnits('filled_quantity')
      .notNull()
      .default(sql`0`),
    /**
     * Cents set aside when a buy was placed. Zero for a sell, which
     * sets aside its shares: the quantity.
     */
    lockedAmount: minorUnits('locked_amount')
      .notNull()
      .default(sql`0`),
    /** Cents the fills have cost (buy) or paid (sell) so far. */
    filledAmount: minorUnits('filled_amount')
      .notNull()
      .default(sql`0`),
    /** How often the broker has been asked about the order. */
    attempt: integer('attempt').notNull().default(0),
    /** When to ask again. Null before it is submitted and once it is final. */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** The broker's reference. Null until it has taken the order. */
    providerRef: text('provider_ref'),
    /** Why it ended without filling all of it, as a stable code. */
    reasonCode: text('reason_code'),
    /** When an unfilled rest stops working. Set for a limit order. */
    expiresAt: timestamptz('expires_at'),
    /** When the customer asked to cancel. The broker may still fill first. */
    cancelRequestedAt: timestamptz('cancel_requested_at'),
    /**
     * The freezes of the customer when this was asked for.
     * With more by now, the account was frozen while it was on its way, and
     * it does not go out by itself (src/server/customers/standing.ts).
     */
    customerFreezes: integer('customer_freezes').notNull().default(0),
    /**
     * The Idempotency-Key of the request that placed it. The unique
     * index below, and the id made from the key (requestRecordId), are
     * the third of the four layers (ADR 0005): a second insert under the
     * same key fails even if the record of the request is gone.
     */
    idempotencyKey: text('idempotency_key'),
    version: rowVersion(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check('orders_side_check', oneOf(table.side, ORDER_SIDES)),
    check('orders_type_check', oneOf(table.type, ORDER_TYPES)),
    check('orders_state_check', oneOf(table.state, ORDER_STATES)),
    check('orders_quantity_check', sql`${table.quantity} > 0`),
    check(
      'orders_filled_quantity_check',
      sql`${table.filledQuantity} >= 0 and ${table.filledQuantity} <= ${table.quantity}`
    ),
    check(
      'orders_prices_check',
      sql`${table.quotePrice} > 0 and ${table.worstPrice} > 0`
    ),
    // A limit order has a price of its own, and a market order has none
    check(
      'orders_limit_price_check',
      sql`(${table.type} = 'limit') = (${table.limitPrice} is not null) and (${table.limitPrice} is null or ${table.limitPrice} > 0)`
    ),
    check(
      'orders_amounts_check',
      sql`${table.lockedAmount} >= 0 and ${table.filledAmount} >= 0`
    ),
    // A buy sets dollars aside. A sell sets its shares aside, so no dollars
    check(
      'orders_locked_amount_check',
      sql`(${table.side} = 'buy') = (${table.lockedAmount} > 0)`
    ),
    // A buy never spends more than it set aside
    check(
      'orders_buy_within_lock_check',
      sql`${table.side} <> 'buy' or ${table.filledAmount} <= ${table.lockedAmount}`
    ),
    // Filled means all of it
    check(
      'orders_filled_state_check',
      sql`${table.state} <> 'filled' or ${table.filledQuantity} = ${table.quantity}`
    ),
    check('orders_attempt_check', sql`${table.attempt} >= 0`),
    check(
      'orders_reason_code_check',
      sql`${table.reasonCode} is null or ${table.reasonCode} ~ ${sql.raw(`'${REASON_CODE_SQL_PATTERN}'`)}`
    ),
    uniqueIndex('orders_idempotency_key')
      .on(table.customerId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    // A customer's orders, newest first
    index('orders_customer_created_idx').on(
      table.customerId,
      table.createdAt.desc(),
      table.id.desc()
    ),
    // What the sweeper scans: orders the broker holds that are due
    index('orders_due_idx')
      .on(table.nextAttemptAt)
      .where(oneOf(table.state, ORDER_STATES_AT_BROKER)),
  ]
)

/**
 * One row per execution the broker reports. Its id is made from the
 * order and the broker's id for it (fillRecordId). It is the reference
 * of the ledger journal that moves the dollars and the shares, so a
 * fill is posted once.
 */
export const orderFills = pgTable(
  'order_fills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    /** Share units. */
    quantity: minorUnits('quantity').notNull(),
    /** Price of one whole share, at the price scale. */
    price: minorUnits('price').notNull(),
    /**
     * Cents this fill cost (buy) or paid (sell): what the order's fills
     * so far come to, rounded once, less what the earlier ones moved.
     * Zero for a part an earlier round-up paid for, or a sell part
     * worth less than a cent.
     */
    amount: minorUnits('amount').notNull(),
    /** When it filled, on the broker's clock. */
    executedAt: timestamptz('executed_at').notNull(),
    /**
     * When the broker pays for it, or is paid. What a sale brought in does
     * not leave before (src/server/limits/room.ts). Null for a fill that the
     * version before this one wrote: the usual day counts for it.
     */
    settlesAt: timestamptz('settles_at'),
    /** The broker's id for the fill. */
    providerFillId: text('provider_fill_id').notNull(),
    /** When the app learned of it, on the app's clock. */
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'order_fills_values_check',
      sql`${table.quantity} > 0 and ${table.price} > 0 and ${table.amount} >= 0`
    ),
    // How many came in lately (src/server/alerts)
    index('order_fills_created_idx').on(table.createdAt),
    // The broker reports a fill again on every poll. It is kept once.
    unique('order_fills_order_provider_fill_key').on(
      table.orderId,
      table.providerFillId
    ),
  ]
)
