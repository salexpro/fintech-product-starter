import 'server-only'

import { and, eq, inArray, sql } from 'drizzle-orm'

import type { Permission } from '~domain/authz/permissions'
import {
  CONVERSION_STATES_UNDER_WAY,
  freezeOutcomeOf,
  ORDER_STATES_UNDER_WAY,
  TRANSFER_STATES_UNDER_WAY,
  type FreezeEffect,
  type FreezeOutcome,
} from '~domain/customers/under-way'
import { wasFrozenSince } from '~domain/customers/freeze'
import {
  CONVERSION_AGGREGATE,
  CONVERSION_EVENTS,
} from '~server/conversions/events'
import {
  opsConversionSummaryOf,
  type OpsConversionSummaryBody,
} from '~server/conversions/ops-read'
import { stuckConversions } from '~server/conversions/sweeper'
import type { Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { conversions, orders, transfers } from '~server/db/schema'
import { ORDER_AGGREGATE, ORDER_EVENTS } from '~server/orders/events'
import {
  opsOrderSummaryOf,
  type OpsOrderSummaryBody,
} from '~server/orders/ops-read'
import { stuckOrders } from '~server/orders/sweeper'
import { freezeOutcomesOf, handOversThatRan } from '~server/transfers/hand-over'
import {
  opsTransferSummaryOf,
  type OpsTransferSummaryBody,
} from '~server/transfers/ops-read'
import { hasDeadEvent } from '~server/work/unfinished'

import type { Customer } from './customers'

/**
 * Everything a customer has under way, and what a freeze does to each: the
 * page shows it before somebody freezes the account and after, and the
 * freeze answers with it. The rules are in src/domain/customers/under-way.ts.
 *
 * Each part is there only for somebody who may open its own list.
 */
export interface UnderWay {
  transfers: { transfer: OpsTransferSummaryBody; freeze: FreezeView }[] | null
  orders: { order: OpsOrderSummaryBody; freeze: FreezeView }[] | null
  conversions:
    { conversion: OpsConversionSummaryBody; freeze: FreezeView }[] | null
}

interface FreezeView {
  effect: FreezeEffect
  /** The same in a sentence, for the account as it is now. */
  note: string
  /** Whether a freeze has decided it. Otherwise it says what one would do. */
  inForce: boolean
}

/** The newest of each kind that are sent. A freeze stops them all. */
export const MOST_UNDER_WAY = 100

export async function underWayOf(
  tx: Tx,
  input: {
    customer: Customer
    /** What the customer is called, for the rows. */
    customerName: string | null
    permissions: readonly Permission[]
    now: Date
  }
): Promise<UnderWay> {
  const { customer, customerName, permissions, now } = input
  const can = (permission: Permission) => permissions.includes(permission)

  const freezeOf = (
    record: { customerFreezes: number },
    { effect, before, after }: FreezeOutcome
  ): FreezeView => {
    // As whyItStops decides it at the hand-over
    const inForce =
      customer.status !== 'active' || wasFrozenSince(record, customer)
    return { effect, note: inForce ? after : before, inForce }
  }

  return {
    transfers: can('ops:transfers:read') ? await transfersOf() : null,
    orders: can('ops:orders:read') ? await ordersOf() : null,
    conversions: can('ops:orders:read') ? await conversionsOf() : null,
  }

  async function transfersOf() {
    const rows = await tx
      .select()
      .from(transfers)
      .where(
        and(
          eq(transfers.customerId, customer.id),
          inArray(transfers.state, [...TRANSFER_STATES_UNDER_WAY])
        )
      )
      .orderBy(...newestFirst(transfers.createdAt, transfers.id))
      .limit(MOST_UNDER_WAY)
    const outcomes = await freezeOutcomesOf(tx, rows)
    return rows.map((transfer, index) => ({
      transfer: opsTransferSummaryOf(transfer, customerName),
      freeze: freezeOf(transfer, outcomes[index]),
    }))
  }

  async function ordersOf() {
    const rows = await tx
      .select({
        order: orders,
        stuck: sql<boolean>`${stuckOrders(now)}`,
        dead: sql<boolean>`${hasDeadEvent(ORDER_AGGREGATE, orders.id)}`,
      })
      .from(orders)
      .where(
        and(
          eq(orders.customerId, customer.id),
          inArray(orders.state, [...ORDER_STATES_UNDER_WAY])
        )
      )
      .orderBy(...newestFirst(orders.createdAt, orders.id))
      .limit(MOST_UNDER_WAY)
    const ran = await handOversThatRan(
      tx,
      ORDER_AGGREGATE,
      [ORDER_EVENTS.created],
      rows.map(({ order }) => order.id)
    )
    return rows.map(({ order, stuck, dead }) => ({
      order: opsOrderSummaryOf(order, { stuck, dead, now, customerName }),
      freeze: freezeOf(
        order,
        freezeOutcomeOf({
          type: 'order',
          state: order.state,
          mayHaveLeft: ran.has(order.id),
        })
      ),
    }))
  }

  async function conversionsOf() {
    const rows = await tx
      .select({
        conversion: conversions,
        stuck: sql<boolean>`${stuckConversions(now)}`,
        dead: sql<boolean>`${hasDeadEvent(CONVERSION_AGGREGATE, conversions.id)}`,
      })
      .from(conversions)
      .where(
        and(
          eq(conversions.customerId, customer.id),
          inArray(conversions.state, [...CONVERSION_STATES_UNDER_WAY])
        )
      )
      .orderBy(...newestFirst(conversions.createdAt, conversions.id))
      .limit(MOST_UNDER_WAY)
    const ran = await handOversThatRan(
      tx,
      CONVERSION_AGGREGATE,
      [CONVERSION_EVENTS.created],
      rows.map(({ conversion }) => conversion.id)
    )
    return rows.map(({ conversion, stuck, dead }) => ({
      conversion: opsConversionSummaryOf(conversion, {
        stuck,
        dead,
        now,
        customerName,
      }),
      freeze: freezeOf(
        conversion,
        freezeOutcomeOf({
          type: 'conversion',
          state: conversion.state,
          mayHaveLeft: ran.has(conversion.id),
        })
      ),
    }))
  }
}
