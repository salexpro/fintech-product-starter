import 'server-only'

import { and, asc, desc, eq, notInArray, or, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import {
  CONVERSION_REASONS,
  isConversionFinal,
  type ConversionDirection,
  type ConversionReason,
  type ConversionState,
} from '~domain/conversions/conversion'
import {
  conversionOpsGate,
  conversionPollingEndsAt,
  isPastConversionPolling,
} from '~domain/conversions/ops-gate'
import { CONVERSION_STATES_UNDER_WAY } from '~domain/customers/under-way'
import { acusdFor } from '~domain/ledger/templates'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineDescription } from '~domain/shared/timeline'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { conversions } from '~server/db/schema'
import { journeyCheckOf } from '~server/demo/journeys'
import type {
  OpsListView,
  opsConversionSchema,
  opsConversionSummarySchema,
} from '~server/http/contracts/ops-orders'
import { postingsFor } from '~server/ops'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { customerNames } from '~server/ops/people'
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
} from '~server/orders/ops-shared'
import { timelineOf, toTimeline } from '~server/transitions'
import { hasDeadEvent } from '~server/work/unfinished'

import { CONVERSION_AGGREGATE } from './events'
import type { Conversion } from './store'
import { stuckConversions } from './sweeper'

/**
 * What the ops console reads of conversions, for the routes under
 * /api/ops/v1/conversions: the list with its stuck view, and one
 * conversion with what a person needs to understand it.
 */

export type OpsConversionSummaryBody = z.input<
  typeof opsConversionSummarySchema
>
export type OpsConversionBody = z.input<typeof opsConversionSchema>

/**
 * Why a stuck conversion is stuck, or null for one that is not. A dead
 * event comes first: polling again does nothing for the conversion
 * until the event is requeued.
 */
function stuckReason(
  conversion: Conversion,
  context: { stuck: boolean; dead: boolean; now: Date }
) {
  if (!context.stuck) return null
  if (context.dead) return 'held_back'
  return isPastConversionPolling(conversion, context.now)
    ? 'polling_ended'
    : 'held_back'
}

/** A conversion as the ops list shows it. `stuck` is the sweeper's rule. */
export function opsConversionSummaryOf(
  conversion: Conversion,
  context: {
    stuck: boolean
    dead: boolean
    now: Date
    customerName: string | null
  }
): OpsConversionSummaryBody {
  return {
    id: conversion.id,
    customerId: conversion.customerId,
    customerName: context.customerName,
    direction: conversion.direction,
    usdAmount: formatDecimal(conversion.usdAmount, ASSETS.USD.scale),
    acusdAmount: formatDecimal(
      acusdFor(conversion.usdAmount),
      ASSETS.ACUSD.scale
    ),
    state: conversion.state,
    reasonCode: conversion.reasonCode,
    attempt: conversion.attempt,
    nextAttemptAt: conversion.nextAttemptAt?.toISOString() ?? null,
    pollingSince: conversion.pollingSince?.toISOString() ?? null,
    pollingEndsAt: conversionPollingEndsAt(conversion)?.toISOString() ?? null,
    stuck: stuckReason(conversion, context),
    createdAt: conversion.createdAt.toISOString(),
    updatedAt: conversion.updatedAt.toISOString(),
    version: conversion.version,
  }
}

// The list

export interface OpsConversionFilters {
  state?: ConversionState
  /** Only what is over, however it ended (CONVERSION_STATES_UNDER_WAY). */
  hasEnded?: boolean
  direction?: ConversionDirection
  customerId?: string
  conversionId?: string
  /** The id of a conversion, or of a customer. */
  search?: string
}

const listOf = (view: OpsListView) => `ops-conversions:${view}`

export function decodeOpsConversionCursor(
  text: string,
  view: OpsListView
): OpsCursor | null {
  return decodeOpsCursor(text, listOf(view))
}

export function encodeOpsConversionCursor(
  cursor: OpsCursor,
  view: OpsListView
): string {
  return encodeOpsCursor(cursor, listOf(view))
}

/**
 * One page of conversions. The stuck view has the conversions the
 * sweeper leaves for a person, by the very condition it counts them
 * with (stuckConversions), oldest first. The view of all conversions
 * runs newest first. Each filter narrows either view.
 */
export async function listOpsConversions(
  db: Executor,
  input: {
    view: OpsListView
    filters: OpsConversionFilters
    cursor: OpsCursor | null
    limit: number
    now: Date
    /** The person asking. Their own conversions are left out. */
    viewerId: string
    auth: AuthAdapter
  }
): Promise<{
  conversions: OpsConversionSummaryBody[]
  nextCursor: string | null
}> {
  const { view, filters, cursor, limit, now } = input
  const oldestFirst = view === 'stuck'
  const stuck = stuckConversions(now)
  const t = conversions

  const conditions: (SQL | undefined)[] = [
    notOwnedBy(input.viewerId, t.customerId),
    view === 'stuck' ? stuck : undefined,
    filters.state ? eq(t.state, filters.state) : undefined,
    filters.hasEnded
      ? notInArray(t.state, [...CONVERSION_STATES_UNDER_WAY])
      : undefined,
    filters.direction ? eq(t.direction, filters.direction) : undefined,
    filters.customerId ? eq(t.customerId, filters.customerId) : undefined,
    filters.conversionId ? eq(t.id, filters.conversionId) : undefined,
    filters.search
      ? or(eq(t.id, filters.search), eq(t.customerId, filters.search))
      : undefined,
    afterCursor({ at: t.createdAt, id: t.id }, cursor, oldestFirst),
  ]

  const rows = await db
    .select({
      conversion: t,
      stuck: sql<boolean>`${stuck}`,
      dead: sql<boolean>`${hasDeadEvent(CONVERSION_AGGREGATE, t.id)}`,
    })
    .from(t)
    .where(and(...conditions))
    .orderBy(
      ...(oldestFirst
        ? [asc(t.createdAt), asc(t.id)]
        : [desc(t.createdAt), desc(t.id)])
    )
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const nameOf = await customerNames(
    db,
    input.auth,
    page.map((row) => row.conversion.customerId)
  )
  return {
    conversions: page.map((row) =>
      opsConversionSummaryOf(row.conversion, {
        stuck: row.stuck,
        dead: row.dead,
        now,
        customerName: nameOf(row.conversion.customerId),
      })
    ),
    nextCursor:
      rows.length > limit && last
        ? encodeOpsConversionCursor(
            { at: last.conversion.createdAt, id: last.conversion.id },
            view
          )
        : null,
  }
}

// One conversion

/** The conversion with this id, or null. */
export async function findOpsConversion(
  db: Executor,
  conversionId: string,
  /** The person asking. Their own conversion is one that does not exist. */
  viewerId: string
): Promise<Conversion | null> {
  const [row] = await db
    .select()
    .from(conversions)
    .where(
      and(
        eq(conversions.id, conversionId),
        notOwnedBy(viewerId, conversions.customerId)
      )
    )
  return row ?? null
}

async function isStuck(db: Executor, conversionId: string, now: Date) {
  const [row] = await db
    .select({ stuck: sql<boolean>`${stuckConversions(now)}` })
    .from(conversions)
    .where(eq(conversions.id, conversionId))
  return row?.stuck ?? false
}

const REASON_LABELS: Record<ConversionReason, string> = {
  [CONVERSION_REASONS.issuer_rejected]: 'The issuer refused it.',
  [CONVERSION_REASONS.chain_failed]: 'The chain did not confirm it.',
  [CONVERSION_REASONS.account_paused]:
    'The account was frozen before it went to the issuer.',
}

function reasonText(reason: string | null): string | undefined {
  if (reason === null) return undefined
  return Object.hasOwn(REASON_LABELS, reason)
    ? REASON_LABELS[reason as ConversionReason]
    : `Reason ${reason}.`
}

/** The moves of a conversion in words for ops, with its own states. */
function opsConversionTimeline(
  conversion: Conversion,
  moves: Awaited<ReturnType<typeof timelineOf>>
) {
  const final = isConversionFinal(conversion.state)
  const latest = moves.at(-1)?.id
  const underWay = (id: bigint) => !final && id === latest

  return toTimeline(moves, (move): TimelineDescription | null => {
    switch (move.toState) {
      case 'locked':
        return {
          state: 'locked',
          title: 'Requested',
          description:
            conversion.direction === 'mint'
              ? 'Its dollars were set aside.'
              : 'Its ACUSD was set aside.',
          tone: underWay(move.id) ? 'current' : 'done',
        }
      case 'submitted':
        return {
          state: 'submitted',
          title: 'Taken by the issuer',
          description: 'Reserved and submitted were posted.',
          tone: underWay(move.id) ? 'current' : 'done',
        }
      case 'confirmed':
        return { state: 'confirmed', title: 'Confirmed', tone: 'done' }
      case 'failed':
        return {
          state: 'failed',
          title: 'Failed',
          description: reasonText(move.reason),
          tone: 'failed',
        }
      default:
        return null
    }
  })
}

/**
 * Everything the detail screen shows of a conversion: the conversion,
 * its customer, its moves, its journals, its audit trail for a role
 * that reads the audit log, the outbox events of its aggregate, and
 * whether this viewer may have it polled again now.
 *
 * Pass a transaction that sees one moment: readSnapshot for a read, or
 * the transaction of the action that holds the row's lock.
 */
export async function opsConversionView(
  db: Executor,
  input: {
    conversion: Conversion
    auth: AuthAdapter
    viewer: OpsViewer
    now: Date
  }
): Promise<OpsConversionBody> {
  const { conversion, auth, viewer, now } = input
  const customer = await customerRowOf(db, conversion.customerId)
  const nameOf = await customerNames(db, auth, [customer.id])
  const moves = await timelineOf(db, CONVERSION_AGGREGATE, conversion.id)
  const stuck = await isStuck(db, conversion.id, now)
  const events = await eventFlagsOf(db, {
    table: conversions,
    idColumn: conversions.id,
    aggregateType: CONVERSION_AGGREGATE,
    id: conversion.id,
  })

  return {
    ...opsConversionSummaryOf(conversion, {
      stuck,
      dead: events.dead,
      now,
      customerName: nameOf(customer.id),
    }),
    issuerReference: conversion.providerRef,
    customer: await customerViewOf(db, auth, customer),
    timeline: opsConversionTimeline(conversion, moves),
    // Each part is sent only to a role that reads its area
    postings: viewer.permissions.includes(POSTINGS_PERMISSION)
      ? await postingsFor(db, [conversion.id])
      : null,
    auditTrail: await auditTrail(db, {
      targetType: 'conversion',
      targetId: conversion.id,
      auth,
      permissions: viewer.permissions,
    }),
    events: viewer.permissions.includes(EVENTS_PERMISSION)
      ? await recordEventsOf(db, CONVERSION_AGGREGATE, conversion.id)
      : null,
    actions: conversionOpsGate({
      conversion,
      events,
      now,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await journeyCheckOf(db, viewer.journey, {
        type: 'conversion',
        id: conversion.id,
      }),
    }),
  }
}
