import 'server-only'

import { and, asc, count, eq, isNull, min, ne, sql } from 'drizzle-orm'

import type { AlertSeverity, Problem } from '~domain/alerts/checks'
import { severityOf, wordsFor } from '~domain/alerts/words'
import type { Permission } from '~domain/authz/permissions'
import { isCountedOnHome } from '~domain/ops/attention'
import { holdsPermission } from '~domain/ops/gate'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { countPendingApprovals } from '~server/approvals/ops-read'
import { countBusinessReviews } from '~server/business/review'
import type { ImportProblem } from '~domain/reconciliation/statement'
import { countOpenHolds } from '~server/compliance/ops'
import { stuckConversions } from '~server/conversions/sweeper'
import type { Executor } from '~server/db/client'
import {
  alerts,
  conversions,
  orders,
  outboxEvents,
  systemSwitches,
  transfers,
} from '~server/db/schema'
import { isInTigerBeetle } from '~server/ledger/choice'
import { countStuckDifferences } from '~server/ledger/differences'
import { countReviewQueue } from '~server/onboarding/review'
import { stuckOrders } from '~server/orders/sweeper'
import { countOpenBreaks } from '~server/reconciliation/ops-read'
import { importStatus } from '~server/reconciliation/source'
import { stuckTransfer } from '~server/transfers/sweepers'
import { countTravelRuleReviews } from '~server/travel-rule/ops'

import { eventNotAboutViewer, notOwnedBy } from './own-records'

/**
 * What needs attention, for the home of the ops console: how much waits
 * for a person in each area, since when the oldest has, which alerts are
 * open, and whether the emergency stop is on. The figures of money next
 * to it are in money.ts.
 *
 * Each count is the one its own area keeps, so the home never disagrees
 * with the place it links to:
 *
 * - identity and business reviews, holds, Travel Rule reviews, requests
 *   for a second person, parked transfers, stuck orders and stuck
 *   conversions are counted as their lists show them, without the
 *   viewer's own (notOwnedBy);
 * - orders and conversions are counted by their sweepers' own
 *   conditions, the ones that give a run its `stuck` (stuckOrders,
 *   stuckConversions), and the other stuck transfers by the transfer
 *   sweeper's (stuckTransfer), each without the viewer's own;
 * - dead events are the events with the status `dead`, without those of
 *   the viewer's own records, as the outbox list shows them;
 * - open reconciliation breaks are counted as their list shows them,
 *   and the import is judged as its sweeper judges it;
 * - with the ledger in TigerBeetle, the journals it does not agree on
 *   with Postgres are counted by the job that compares the two. As with
 *   the ledger's health, that is the whole ledger: Postgres often has no
 *   record that says whose such a journal is.
 *
 * Open alerts are the whole platform's too. They name no record, and do not
 * say how many are behind them. The ones about a queue are neither named nor
 * counted here: the home shows the queue itself, as far as this viewer may
 * see it. A number that has them in it would tell somebody whose own list is
 * empty that something of theirs is in there.
 *
 * No other count includes the viewer's own records, and none can be taken
 * from another to work out how many of theirs there are. The counts
 * are read in one snapshot, so they agree with each other.
 *
 * A person sees only the counts their roles let them read. The
 * emergency stop is for everyone who opens the console: it changes
 * what every area does.
 */

/** The read permission each count needs, next to opening the console. */
export const OVERVIEW_PERMISSIONS = {
  identityReviews: 'ops:kyc:read',
  businessReviews: 'ops:kyb:read',
  holds: 'ops:holds:read',
  travelRuleReviews: 'ops:travel-rule:read',
  approvals: 'ops:approvals:read',
  transfers: 'ops:transfers:read',
  outbox: 'ops:outbox:read',
  orders: 'ops:orders:read',
  // Conversions are read with the orders permission: one area, two lists
  conversions: 'ops:orders:read',
  reconciliation: 'ops:recon:read',
  ledger: 'ops:ledger:read',
  alerts: 'ops:alerts:read',
} as const satisfies Record<string, Permission>

export type OverviewArea = keyof typeof OVERVIEW_PERMISSIONS

export interface OpsOverview {
  identityReviews?: { waiting: number; oldestAt: string | null }
  businessReviews?: { waiting: number; oldestAt: string | null }
  holds?: { open: number; oldestAt: string | null }
  travelRuleReviews?: { waiting: number; oldestAt: string | null }
  approvals?: { waiting: number; oldestAt: string | null }
  transfers?: {
    parked: number
    oldestParkedAt: string | null
    otherStuck: number
  }
  outbox?: { dead: number; oldestAt: string | null }
  orders?: { stuck: number; oldestAt: string | null }
  conversions?: { stuck: number; oldestAt: string | null }
  reconciliation?: {
    openBreaks: number
    oldestAt: string | null
    importProblem: ImportProblem | null
  }
  /** Only with the ledger in TigerBeetle. */
  ledger?: { stuck: number }
  alerts?: {
    /** The open ones that are not about a queue the home counts, the oldest first. */
    platform: {
      id: string
      check: string
      severity: AlertSeverity
      title: string
      openedAt: string
    }[]
  }
  emergencyStop: { on: boolean; changedAt: string | null }
}

/** The areas whose counts these permissions may read, in the home's order. */
export function overviewAreasFor(
  permissions: readonly Permission[]
): OverviewArea[] {
  return (Object.keys(OVERVIEW_PERMISSIONS) as OverviewArea[]).filter((area) =>
    holdsPermission(permissions, OVERVIEW_PERMISSIONS[area])
  )
}

const iso = (at: Date | null) => (at ? at.toISOString() : null)

/**
 * The transfers that need a person, as this viewer may see them: the
 * parked ones, since when the oldest has waited, by when each was last
 * parked (`parked_at`), the order of the list's queue, and how many
 * more the transfer sweeper counts as stuck (stuckTransfer). The list
 * leaves out the viewer's own, and so do these counts.
 */
async function transfersNeedingAPerson(db: Executor, viewerId: string) {
  const parked = eq(transfers.state, 'parked')
  const [row] = await db
    .select({
      parked: sql<number>`count(*) filter (where ${parked})`.mapWith(Number),
      oldestAt:
        sql<Date | null>`min(${transfers.parkedAt}) filter (where ${parked})`.mapWith(
          transfers.parkedAt
        ),
      otherStuck:
        sql<number>`count(*) filter (where ${ne(transfers.state, 'parked')})`.mapWith(
          Number
        ),
    })
    .from(transfers)
    .where(and(stuckTransfer(), notOwnedBy(viewerId, transfers.customerId)))
  return row
}

/** Dead events, as the outbox list shows them to this viewer. */
async function deadEvents(db: Executor, viewerId: string) {
  const [row] = await db
    .select({ dead: count(), oldestAt: min(outboxEvents.createdAt) })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.status, 'dead'), eventNotAboutViewer(viewerId)))
  return row
}

/** The orders the sweeper left for a person, as their list shows them. */
async function ordersNeedingAPerson(db: Executor, viewerId: string, now: Date) {
  const [row] = await db
    .select({ stuck: count(), oldestAt: min(orders.createdAt) })
    .from(orders)
    .where(and(stuckOrders(now), notOwnedBy(viewerId, orders.customerId)))
  return row
}

/** The conversions the sweeper left for a person, as their list shows them. */
async function conversionsNeedingAPerson(
  db: Executor,
  viewerId: string,
  now: Date
) {
  const [row] = await db
    .select({ stuck: count(), oldestAt: min(conversions.createdAt) })
    .from(conversions)
    .where(
      and(stuckConversions(now), notOwnedBy(viewerId, conversions.customerId))
    )
  return row
}

/** Alerts whose problem is still there, but for those about a queue. */
async function openAlerts(db: Executor): Promise<OpsOverview['alerts']> {
  const open = await db
    .select()
    .from(alerts)
    .where(isNull(alerts.closedAt))
    .orderBy(asc(alerts.openedAt), asc(alerts.id))
  return {
    platform: open
      .filter((alert) => !isCountedOnHome(alert))
      .map((alert) => ({
        id: alert.id,
        check: alert.check,
        severity: severityOf(alert),
        // The columns of the row are the problem (src/server/alerts/watch.ts)
        title: wordsFor(alert as unknown as Problem).title,
        openedAt: alert.openedAt.toISOString(),
      })),
  }
}

async function emergencyStop(db: Executor) {
  const [row] = await db
    .select({ on: systemSwitches.value, changedAt: systemSwitches.updatedAt })
    .from(systemSwitches)
    .where(eq(systemSwitches.key, OUTBOX_PAUSED_SWITCH))
  // A switch nobody has set is off
  return { on: row?.on ?? false, changedAt: iso(row?.changedAt ?? null) }
}

/**
 * The counts this viewer may read. `now` is the app's clock, the one
 * the sweepers decide by. Give it a snapshot (readSnapshot), so every
 * count is read at one moment. The reads go one after the other: one
 * transaction is one connection.
 */
export async function opsOverview(
  db: Executor,
  input: { viewerId: string; permissions: readonly Permission[]; now: Date }
): Promise<OpsOverview> {
  const areas = new Set(overviewAreasFor(input.permissions))
  const when = <T>(area: OverviewArea, read: () => Promise<T>) =>
    areas.has(area) ? read() : Promise.resolve(undefined)

  const stop = await emergencyStop(db)
  const reviews = await when('identityReviews', () =>
    countReviewQueue(db, input.viewerId)
  )
  const businesses = await when('businessReviews', () =>
    countBusinessReviews(db, input.viewerId)
  )
  const holds = await when('holds', () => countOpenHolds(db, input.viewerId))
  const travelRule = await when('travelRuleReviews', () =>
    countTravelRuleReviews(db, input.viewerId)
  )
  const approvals = await when('approvals', () =>
    countPendingApprovals(db, input.viewerId)
  )
  const needing = await when('transfers', () =>
    transfersNeedingAPerson(db, input.viewerId)
  )
  const dead = await when('outbox', () => deadEvents(db, input.viewerId))
  const ordering = await when('orders', () =>
    ordersNeedingAPerson(db, input.viewerId, input.now)
  )
  const converting = await when('conversions', () =>
    conversionsNeedingAPerson(db, input.viewerId, input.now)
  )
  const reconciliation = await when('reconciliation', async () => ({
    breaks: await countOpenBreaks(db, input.viewerId),
    status: await importStatus(db, input.now),
  }))
  const alerting = await when('alerts', () => openAlerts(db))
  const differences = isInTigerBeetle()
    ? await when('ledger', () => countStuckDifferences(db, input.now))
    : undefined

  return {
    ...(reviews && {
      identityReviews: {
        waiting: reviews.waiting,
        oldestAt: iso(reviews.oldestAt),
      },
    }),
    ...(businesses && {
      businessReviews: {
        waiting: businesses.waiting,
        oldestAt: iso(businesses.oldestAt),
      },
    }),
    ...(holds && {
      holds: { open: holds.open, oldestAt: iso(holds.oldestAt) },
    }),
    ...(travelRule && {
      travelRuleReviews: {
        waiting: travelRule.waiting,
        oldestAt: iso(travelRule.oldestAt),
      },
    }),
    ...(approvals && {
      approvals: {
        waiting: approvals.waiting,
        oldestAt: iso(approvals.oldestAt),
      },
    }),
    ...(needing && {
      transfers: {
        parked: needing.parked,
        oldestParkedAt: iso(needing.oldestAt ?? null),
        otherStuck: needing.otherStuck,
      },
    }),
    ...(dead && {
      outbox: { dead: dead.dead, oldestAt: iso(dead.oldestAt) },
    }),
    ...(ordering && {
      orders: { stuck: ordering.stuck, oldestAt: iso(ordering.oldestAt) },
    }),
    ...(converting && {
      conversions: {
        stuck: converting.stuck,
        oldestAt: iso(converting.oldestAt),
      },
    }),
    ...(reconciliation && {
      reconciliation: {
        openBreaks: reconciliation.breaks.open,
        oldestAt: iso(reconciliation.breaks.oldestAt),
        importProblem: reconciliation.status.problem,
      },
    }),
    ...(differences !== undefined && { ledger: { stuck: differences } }),
    ...(alerting && { alerts: alerting }),
    emergencyStop: stop,
  }
}
