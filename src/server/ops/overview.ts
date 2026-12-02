import 'server-only'

import { count, eq, sql } from 'drizzle-orm'

import type { Permission } from '~domain/authz/permissions'
import { holdsPermission } from '~domain/ops/gate'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { countOpenHolds } from '~server/compliance/ops'
import { countStuck as countStuckConversions } from '~server/conversions/sweeper'
import type { Executor } from '~server/db/client'
import {
  customers,
  outboxEvents,
  systemSwitches,
  transfers,
} from '~server/db/schema'
import { countReviewQueue } from '~server/onboarding/review'
import { countStuck as countStuckOrders } from '~server/orders/sweeper'
import { stuckTransfers } from '~server/transfers/sweepers'

/**
 * What the home of the ops console shows: how much waits for a person
 * in each area, and whether the emergency stop is on.
 *
 * Each count is the one its own area keeps, so the home never disagrees
 * with the place it links to:
 *
 * - identity reviews, holds and parked transfers are counted as their
 *   lists show them, without the viewer's own;
 * - transfers, orders and conversions are counted by their sweepers'
 *   own functions, the ones that give a run its `stuck`;
 * - dead events are every event with the status `dead`.
 *
 * A person sees only the counts their roles let them read. The
 * emergency stop is for everyone who opens the console: it changes
 * what every area does.
 */

/** The read permission each count needs, next to opening the console. */
export const OVERVIEW_PERMISSIONS = {
  identityReviews: 'ops:kyc:read',
  holds: 'ops:holds:read',
  transfers: 'ops:transfers:read',
  outbox: 'ops:outbox:read',
  orders: 'ops:orders:read',
  // Conversions are read with the orders permission: one area, two lists
  conversions: 'ops:orders:read',
} as const satisfies Record<string, Permission>

export type OverviewArea = keyof typeof OVERVIEW_PERMISSIONS

export interface OpsOverview {
  identityReviews?: { waiting: number; oldestAt: string | null }
  holds?: { open: number; oldestAt: string | null }
  transfers?: {
    parked: number
    oldestParkedAt: string | null
    stuck: number
    otherStuck: number
  }
  outbox?: { dead: number }
  orders?: { stuck: number }
  conversions?: { stuck: number }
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
 * The parked transfers, as many as there are and the ones this viewer
 * may see, and since when the oldest of those has waited. The list
 * leaves out the viewer's own, and so does this count. Parking clears
 * the next check, and nothing moves a parked transfer but a person, so
 * its last change is when it was parked. Every parked transfer is also
 * in stuckTransfers, whoever's it is.
 */
async function parkedTransfers(db: Executor, viewerId: string) {
  const someoneElse = sql`not exists (
    select 1 from ${customers}
     where ${customers.id} = ${transfers.customerId}
       and ${customers.userId} = ${viewerId})`
  const [row] = await db
    .select({
      all: count(),
      parked: sql<number>`count(*) filter (where ${someoneElse})`.mapWith(
        Number
      ),
      oldestAt:
        sql<Date | null>`min(${transfers.updatedAt}) filter (where ${someoneElse})`.mapWith(
          transfers.updatedAt
        ),
    })
    .from(transfers)
    .where(eq(transfers.state, 'parked'))
  return row
}

async function deadEvents(db: Executor): Promise<number> {
  const [row] = await db
    .select({ dead: count() })
    .from(outboxEvents)
    .where(eq(outboxEvents.status, 'dead'))
  return row.dead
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
 * The counts this viewer may read, asked side by side. `now` is the
 * app's clock, the one the sweepers decide by.
 */
export async function opsOverview(
  db: Executor,
  input: { viewerId: string; permissions: readonly Permission[]; now: Date }
): Promise<OpsOverview> {
  const areas = new Set(overviewAreasFor(input.permissions))
  const when = <T>(area: OverviewArea, read: () => Promise<T>) =>
    areas.has(area) ? read() : Promise.resolve(undefined)

  const [stop, reviews, holds, parked, stuck, dead, orders, conversions] =
    await Promise.all([
      emergencyStop(db),
      when('identityReviews', () => countReviewQueue(db, input.viewerId)),
      when('holds', () => countOpenHolds(db, input.viewerId)),
      when('transfers', () => parkedTransfers(db, input.viewerId)),
      when('transfers', () => stuckTransfers(db)),
      when('outbox', () => deadEvents(db)),
      when('orders', () => countStuckOrders(db, input.now)),
      when('conversions', () => countStuckConversions(db, input.now)),
    ])

  return {
    ...(reviews && {
      identityReviews: {
        waiting: reviews.waiting,
        oldestAt: iso(reviews.oldestAt),
      },
    }),
    ...(holds && {
      holds: { open: holds.open, oldestAt: iso(holds.oldestAt) },
    }),
    ...(parked &&
      stuck !== undefined && {
        transfers: {
          parked: parked.parked,
          oldestParkedAt: iso(parked.oldestAt ?? null),
          stuck,
          // Parked transfers are in stuck whoever's they are, so the
          // others are what is left once every parked one is taken out
          otherStuck: stuck - parked.all,
        },
      }),
    ...(dead !== undefined && { outbox: { dead } }),
    ...(orders !== undefined && { orders: { stuck: orders } }),
    ...(conversions !== undefined && { conversions: { stuck: conversions } }),
    emergencyStop: stop,
  }
}
