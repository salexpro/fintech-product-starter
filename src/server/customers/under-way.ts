import 'server-only'

import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm'

import type { Permission } from '~domain/authz/permissions'
import {
  CONVERSION_STATES_UNDER_WAY,
  freezeOutcomeOf,
  ORDER_STATES_UNDER_WAY,
  TRANSFER_STATES_UNDER_WAY,
  type FreezeEffect,
  type UnderWayFacts,
} from '~domain/customers/under-way'
import { wasFrozenSince } from '~domain/customers/freeze'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { neverHandedOver } from '~domain/transfers/ops-gate'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import {
  CONVERSION_AGGREGATE,
  CONVERSION_EVENTS,
} from '~server/conversions/events'
import {
  opsConversionSummaryOf,
  type OpsConversionSummaryBody,
} from '~server/conversions/ops-read'
import { stuckConversions } from '~server/conversions/sweeper'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { conversions, orders, outboxEvents, transfers } from '~server/db/schema'
import { ORDER_AGGREGATE, ORDER_EVENTS } from '~server/orders/events'
import {
  opsOrderSummaryOf,
  type OpsOrderSummaryBody,
} from '~server/orders/ops-read'
import { stuckOrders } from '~server/orders/sweeper'
import { mayBeAtProvider } from '~server/transfers/handlers'
import type { Transfer } from '~server/transfers/moves'
import {
  opsTransferSummaryOf,
  parkProviderMayHave,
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

/**
 * Of these records, the ones whose hand-over to a provider has run and has
 * not ended. It may have reached the provider, or be doing so now.
 */
async function handOversThatRan(
  db: Executor,
  aggregateType: string,
  handOver: readonly string[],
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db
    .selectDistinct({ id: outboxEvents.aggregateId })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        inArray(outboxEvents.aggregateId, [...ids]),
        inArray(outboxEvents.type, [...handOver]),
        ne(outboxEvents.status, 'done'),
        or(gt(outboxEvents.attempts, 0), gt(outboxEvents.requeues, 0))
      )
    )
  return new Set(rows.map(({ id }) => id))
}

/** Whether the bank or the custodian may have a transfer that is under way. */
async function mayHaveLeft(
  tx: Tx,
  transfer: Transfer,
  hasRun: boolean
): Promise<boolean> {
  switch (transfer.state) {
    // Only a deposit goes to the bank from here. A withdrawal is screened
    case 'created':
      return (
        transfer.kind === 'deposit' &&
        (await mayBeAtProvider(tx, transfer, hasRun))
      )
    case 'submitting':
      return mayBeAtProvider(tx, transfer, hasRun)
    case 'parked':
      return (
        transfer.parkedFrom === 'submitting' &&
        !neverHandedOver({
          transfer,
          providerMayHave: await parkProviderMayHave(tx, transfer),
        })
      )
    default:
      return false
  }
}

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
    facts: UnderWayFacts
  ): FreezeView => {
    const { effect, before, after } = freezeOutcomeOf(facts)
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
    const ran = await handOversThatRan(
      tx,
      TRANSFER_AGGREGATE,
      [TRANSFER_EVENTS.created, TRANSFER_EVENTS.cleared],
      rows.map(({ id }) => id)
    )
    const underWay = []
    for (const transfer of rows) {
      const { kind, rail, state, parkedFrom } = transfer
      underWay.push({
        transfer: opsTransferSummaryOf(transfer, customerName),
        freeze: freezeOf(transfer, {
          type: 'transfer',
          kind,
          rail,
          state,
          parkedFrom,
          mayHaveLeft: await mayHaveLeft(tx, transfer, ran.has(transfer.id)),
        }),
      })
    }
    return underWay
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
      freeze: freezeOf(order, {
        type: 'order',
        state: order.state,
        mayHaveLeft: ran.has(order.id),
      }),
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
      freeze: freezeOf(conversion, {
        type: 'conversion',
        state: conversion.state,
        mayHaveLeft: ran.has(conversion.id),
      }),
    }))
  }
}
