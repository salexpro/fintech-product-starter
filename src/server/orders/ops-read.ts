import 'server-only'

import { and, asc, desc, eq, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { ORDER_STATES_UNDER_WAY } from '~domain/customers/under-way'
import type { z } from 'zod'

import { ASSETS, PRICE_SCALE, SHARE_SCALE } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import {
  isPastOrderPolling,
  orderOpsGate,
  orderPollingEndsAt,
} from '~domain/orders/ops-gate'
import {
  isOrderFinal,
  ORDER_REASONS,
  type OrderReason,
  type OrderSide,
  type OrderState,
} from '~domain/orders/order'
import type { InstrumentSymbol } from '~domain/money/assets'
import type { TimelineDescription } from '~domain/shared/timeline'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { orders } from '~server/db/schema'
import { journeyCheckOf } from '~server/demo/journeys'
import type {
  OpsListView,
  opsOrderSchema,
  opsOrderSummarySchema,
} from '~server/http/contracts/ops-orders'
import { postingsFor } from '~server/ops'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { customerNames } from '~server/ops/people'
import { timelineOf, toTimeline } from '~server/transitions'
import { hasDeadEvent } from '~server/work/unfinished'

import { ORDER_AGGREGATE } from './events'
import {
  afterCursor,
  customerRowOf,
  customerViewOf,
  decodeOpsCursor,
  encodeOpsCursor,
  eventFlagsOf,
  EVENTS_PERMISSION,
  POSTINGS_PERMISSION,
  recordEventsOf,
  type OpsCursor,
  type OpsViewer,
} from './ops-shared'
import { fillsOf, type Order } from './store'
import { stuckOrders } from './sweeper'
import { fillView } from './view'

/**
 * What the ops console reads of orders, for the routes under
 * /api/ops/v1/orders: the list with its stuck view, and one order with
 * everything a person needs to understand it and end it.
 */

export type OpsOrderSummaryBody = z.input<typeof opsOrderSummarySchema>
export type OpsOrderBody = z.input<typeof opsOrderSchema>

const shares = (units: bigint) => formatDecimal(units, SHARE_SCALE)
const price = (units: bigint) => formatDecimal(units, PRICE_SCALE)
const dollars = (units: bigint) => formatDecimal(units, ASSETS.USD.scale)

/** Why a stuck order is stuck, or null for one that is not. */
function stuckReason(
  order: Order,
  context: { stuck: boolean; dead: boolean; now: Date }
) {
  if (!context.stuck) return null
  // A dead event first: it is what a person acts on
  if (context.dead) return 'held_back'
  return isPastOrderPolling(order, context.now) ? 'polling_ended' : 'held_back'
}

/** An order as the ops list shows it. `stuck` is the sweeper's rule. */
export function opsOrderSummaryOf(
  order: Order,
  context: {
    stuck: boolean
    dead: boolean
    now: Date
    customerName: string | null
  }
): OpsOrderSummaryBody {
  return {
    id: order.id,
    customerId: order.customerId,
    customerName: context.customerName,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    quantity: shares(order.quantity),
    filledQuantity: shares(order.filledQuantity),
    limitPrice: order.limitPrice === null ? null : price(order.limitPrice),
    worstPrice: price(order.worstPrice),
    lockedAmount: dollars(order.lockedAmount),
    filledAmount: dollars(order.filledAmount),
    state: order.state,
    reasonCode: order.reasonCode,
    cancelRequested: order.cancelRequestedAt !== null,
    attempt: order.attempt,
    nextAttemptAt: order.nextAttemptAt?.toISOString() ?? null,
    pollingEndsAt: orderPollingEndsAt(order).toISOString(),
    stuck: stuckReason(order, context),
    expiresAt: order.expiresAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    version: order.version,
  }
}

// The list

export interface OpsOrderFilters {
  state?: OrderState
  /** Only what is over, however it ended (ORDER_STATES_UNDER_WAY). */
  hasEnded?: boolean
  side?: OrderSide
  symbol?: InstrumentSymbol
  customerId?: string
  orderId?: string
  /** The id of an order, or of a customer. */
  search?: string
}

/** The name a cursor of a view is written for. */
const listOf = (view: OpsListView) => `ops-orders:${view}`

export function decodeOpsOrderCursor(
  text: string,
  view: OpsListView
): OpsCursor | null {
  return decodeOpsCursor(text, listOf(view))
}

export function encodeOpsOrderCursor(
  cursor: OpsCursor,
  view: OpsListView
): string {
  return encodeOpsCursor(cursor, listOf(view))
}

/**
 * One page of orders. The stuck view has the orders the sweeper leaves
 * for a person, by the very condition it counts them with
 * (stuckOrders), oldest first: the one that has waited longest is on
 * top. The view of all orders runs newest first. Each filter narrows
 * either view.
 *
 * `now` is the app's clock, the one the sweeper decides with.
 */
export async function listOpsOrders(
  db: Executor,
  input: {
    view: OpsListView
    filters: OpsOrderFilters
    cursor: OpsCursor | null
    limit: number
    now: Date
    /** The person asking. Their own orders are left out. */
    viewerId: string
    auth: AuthAdapter
  }
): Promise<{ orders: OpsOrderSummaryBody[]; nextCursor: string | null }> {
  const { view, filters, cursor, limit, now } = input
  const oldestFirst = view === 'stuck'
  const stuck = stuckOrders(now)

  const conditions: (SQL | undefined)[] = [
    notOwnedBy(input.viewerId, orders.customerId),
    view === 'stuck' ? stuck : undefined,
    filters.state ? eq(orders.state, filters.state) : undefined,
    filters.hasEnded
      ? notInArray(orders.state, [...ORDER_STATES_UNDER_WAY])
      : undefined,
    filters.side ? eq(orders.side, filters.side) : undefined,
    filters.symbol ? eq(orders.symbol, filters.symbol) : undefined,
    filters.customerId ? eq(orders.customerId, filters.customerId) : undefined,
    filters.orderId ? eq(orders.id, filters.orderId) : undefined,
    filters.search
      ? or(eq(orders.id, filters.search), eq(orders.customerId, filters.search))
      : undefined,
    afterCursor({ at: orders.createdAt, id: orders.id }, cursor, oldestFirst),
  ]

  const rows = await db
    .select({
      order: orders,
      stuck: sql<boolean>`${stuck}`,
      dead: sql<boolean>`${hasDeadEvent(ORDER_AGGREGATE, orders.id)}`,
    })
    .from(orders)
    .where(and(...conditions))
    .orderBy(
      ...(oldestFirst
        ? [asc(orders.createdAt), asc(orders.id)]
        : [desc(orders.createdAt), desc(orders.id)])
    )
    // One more than asked, to learn whether there is a next page
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const nameOf = await customerNames(
    db,
    input.auth,
    page.map((row) => row.order.customerId)
  )
  return {
    orders: page.map((row) =>
      opsOrderSummaryOf(row.order, {
        stuck: row.stuck,
        dead: row.dead,
        now,
        customerName: nameOf(row.order.customerId),
      })
    ),
    nextCursor:
      rows.length > limit && last
        ? encodeOpsOrderCursor(
            { at: last.order.createdAt, id: last.order.id },
            view
          )
        : null,
  }
}

// One order

/** The order with this id, or null, also for one on the viewer's account. */
export async function findOpsOrder(
  db: Executor,
  orderId: string,
  /** The person asking. Their own order is one that does not exist. */
  viewerId: string
): Promise<Order | null> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), notOwnedBy(viewerId, orders.customerId)))
  return row ?? null
}

/** Whether the sweeper leaves this order for a person, at `now`. */
async function isStuck(db: Executor, orderId: string, now: Date) {
  const [row] = await db
    .select({ stuck: sql<boolean>`${stuckOrders(now)}` })
    .from(orders)
    .where(eq(orders.id, orderId))
  return row?.stuck ?? false
}

/** A reason of an order, in words for ops. */
const REASON_LABELS: Record<OrderReason, string> = {
  [ORDER_REASONS.broker_rejected]: 'The broker refused it.',
  [ORDER_REASONS.price_moved]: 'The price left the buffer of a market order.',
  [ORDER_REASONS.cancelled_by_customer]: 'The customer asked to cancel.',
  [ORDER_REASONS.time_expired]: 'A limit order reached the end of its day.',
  [ORDER_REASONS.market_time_ended]:
    'A market order was still open at the end of its 15 minutes.',
  [ORDER_REASONS.account_paused]: 'The account was frozen.',
}

function reasonText(reason: string | null): string | undefined {
  if (reason === null) return undefined
  return Object.hasOwn(REASON_LABELS, reason)
    ? REASON_LABELS[reason as OrderReason]
    : `Reason ${reason}.`
}

/**
 * The moves of an order in words for ops: the order's own states, and
 * the reason of an end. A step under way is shown as current only while
 * it is the latest and the order is open.
 */
function opsOrderTimeline(
  order: Order,
  moves: Awaited<ReturnType<typeof timelineOf>>
) {
  const final = isOrderFinal(order.state)
  const latest = moves.at(-1)?.id
  const underWay = (id: bigint) => !final && id === latest

  return toTimeline(moves, (move): TimelineDescription | null => {
    switch (move.toState) {
      case 'created':
        return {
          state: 'created',
          title: 'Placed',
          description:
            order.side === 'buy'
              ? 'Its dollars were set aside.'
              : 'Its shares were set aside.',
          tone: underWay(move.id) ? 'current' : 'done',
        }
      case 'submitted':
        return {
          state: 'submitted',
          title: 'Taken by the broker',
          tone: underWay(move.id) ? 'current' : 'done',
        }
      case 'partially_filled':
        return {
          state: 'partially_filled',
          title: 'Partly filled',
          tone: underWay(move.id) ? 'current' : 'done',
        }
      case 'filled':
        return { state: 'filled', title: 'Filled', tone: 'done' }
      case 'cancelled':
        return {
          state: 'cancelled',
          title: 'Cancelled',
          description: reasonText(move.reason),
          tone: 'done',
        }
      case 'rejected':
        return {
          state: 'rejected',
          title: 'Rejected',
          description: reasonText(move.reason),
          tone: 'failed',
        }
      case 'expired':
        return {
          state: 'expired',
          title: 'Expired',
          description: reasonText(move.reason),
          tone: 'failed',
        }
      default:
        return null
    }
  })
}

/**
 * Everything the detail screen shows of an order: the order, its
 * customer and fills, its moves, the journals of the order and of each
 * fill for a role that reads the ledger, its audit trail for a role
 * that reads the audit log, the outbox events of its aggregate for a
 * role that reads the outbox, and whether this viewer may end it at the
 * broker now.
 *
 * It reads several tables after the order. Pass a transaction that
 * sees one moment: readSnapshot for a read, or the transaction of the
 * action that holds the row's lock.
 */
export async function opsOrderView(
  db: Executor,
  input: { order: Order; auth: AuthAdapter; viewer: OpsViewer; now: Date }
): Promise<OpsOrderBody> {
  const { order, auth, viewer, now } = input
  const customer = await customerRowOf(db, order.customerId)
  const nameOf = await customerNames(db, auth, [customer.id])
  const fills = await fillsOf(db, order.id)
  const moves = await timelineOf(db, ORDER_AGGREGATE, order.id)
  const stuck = await isStuck(db, order.id, now)
  const events = await eventFlagsOf(db, {
    table: orders,
    idColumn: orders.id,
    aggregateType: ORDER_AGGREGATE,
    id: order.id,
  })

  return {
    ...opsOrderSummaryOf(order, {
      stuck,
      dead: events.dead,
      now,
      customerName: nameOf(customer.id),
    }),
    quotePrice: price(order.quotePrice),
    brokerReference: order.providerRef,
    customer: await customerViewOf(db, auth, customer),
    fills: fills.map(fillView),
    timeline: opsOrderTimeline(order, moves),
    // Every fill's journals have the fill as their reference. Each
    // part is sent only to a role that reads its area of the console.
    postings: viewer.permissions.includes(POSTINGS_PERMISSION)
      ? await postingsFor(db, [order.id, ...fills.map((fill) => fill.id)])
      : null,
    auditTrail: await auditTrail(db, {
      targetType: 'order',
      targetId: order.id,
      auth,
      permissions: viewer.permissions,
    }),
    events: viewer.permissions.includes(EVENTS_PERMISSION)
      ? await recordEventsOf(db, ORDER_AGGREGATE, order.id)
      : null,
    actions: orderOpsGate({
      order,
      deadEvent: events.dead,
      now,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await journeyCheckOf(db, viewer.journey, {
        type: 'order',
        id: order.id,
      }),
    }),
  }
}
