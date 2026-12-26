import 'server-only'

import { inArray } from 'drizzle-orm'

import { FLOWS, type Flow } from '~domain/alerts/checks'
import type { FlowReading } from '~domain/alerts/quiet'
import type { PlatformReading } from '~domain/alerts/rules'
import { OUTBOX_PAUSED_SWITCH, pausedHandlerOf } from '~domain/outbox/events'
import { knownSwitchKeys } from '~domain/outbox/ops-gate'
import type { Executor } from '~server/db/client'
import {
  failingJobs,
  ledgerSweep,
  systemSwitches,
  type alertWatch,
} from '~server/db/schema'
import { isInTigerBeetle } from '~server/ledger/choice'
import { isLedgerReachable } from '~server/ledger/reachable'
import {
  opsOverview,
  OVERVIEW_PERMISSIONS,
  type OverviewArea,
} from '~server/ops/overview'
import { outboxHandlers } from '~server/outbox/handlers'
import { oldestDueAt } from '~server/outbox/late'
import { importStatus } from '~server/reconciliation/source'

import { readFlow } from './flows'

export type WatchRow = typeof alertWatch.$inferSelect

/**
 * The id of nobody. The counts of the home leave out the viewer's own
 * records, and an alert is about all of them.
 */
const NOBODY = ''

/** The areas of the home where money waits. Identity checks hold none. */
const AREAS = [
  'holds',
  'travelRuleReviews',
  'approvals',
  'transfers',
  'outbox',
  'orders',
  'conversions',
  'reconciliation',
  'ledger',
] as const satisfies readonly OverviewArea[]

const time = (iso: string | null | undefined) => (iso ? new Date(iso) : null)

/** When the whole ledger was last proven right, by the proof of its store. */
async function readProof(
  db: Executor,
  watch: WatchRow
): Promise<PlatformReading['ledgerProof']> {
  if (!isInTigerBeetle()) return { kind: 'sum', at: watch.ledgerProvenAt }
  const [sweep] = await db
    .select({ at: ledgerSweep.comparedAt })
    .from(ledgerSweep)
  return { kind: 'comparison', at: sweep?.at ?? null }
}

/**
 * The switches of background work, all in one read: somebody can turn one off
 * while the app looks, and its state would not go with its time then. Only
 * those the code knows: a pause of a type that a release took out stops
 * nothing, and no screen has it to turn it off.
 */
async function readSwitches(db: Executor) {
  const rows = await db
    .select()
    .from(systemSwitches)
    .where(inArray(systemSwitches.key, knownSwitchKeys(outboxHandlers.types())))
  const times = rows.map(({ updatedAt }) => +updatedAt)
  const stop = rows.find(({ key }) => key === OUTBOX_PAUSED_SWITCH)
  return {
    on: rows
      .filter(({ value }) => value)
      .map(({ key, updatedAt }) => ({ key, since: updatedAt })),
    changedAt: times.length > 0 ? new Date(Math.max(...times)) : null,
    stopChangedAt: stop?.updatedAt ?? null,
  }
}

/** Whether TigerBeetle answers. Asked twice: one slow answer is no outage. */
const isLedgerThere = async () =>
  (await isLedgerReachable()) !== false || (await isLedgerReachable()) !== false

/**
 * How the platform stands, for the rules (problemsIn). What waits is
 * counted the way the home of the console counts it, so an alert and the
 * screen it sends somebody to go by the same rules.
 */
export async function readPlatform(
  db: Executor,
  input: { watch: WatchRow; now: Date }
): Promise<PlatformReading> {
  const { watch, now } = input
  const { checkedAt } = watch
  // Not after now, which a run with a wrong clock can have noted
  const lastLookAt = checkedAt !== null && checkedAt > now ? now : checkedAt
  const overview = await opsOverview(db, {
    viewerId: NOBODY,
    permissions: AREAS.map((area) => OVERVIEW_PERMISSIONS[area]),
    now,
  })
  const switches = await readSwitches(db)
  const pausedTypes = switches.on.flatMap(
    ({ key }) => pausedHandlerOf(key) ?? []
  )
  const flows: Partial<Record<Flow, FlowReading>> = {}
  // A run looks before it asks the providers. So a flow is judged at the look
  // before, or one would seem to have stopped after the app was away
  const until = lastLookAt ?? now
  for (const flow of FLOWS) {
    flows[flow] = await readFlow(db, flow, { now, until })
  }
  const { problem, lastSequence } = await importStatus(db, now)

  const { holds, travelRuleReviews, approvals, transfers, reconciliation } =
    overview
  const waits = (count = 0, oldestAt?: string | null) => ({
    count,
    oldestAt: time(oldestAt),
  })
  const { parked = 0, oldestParkedAt = null, otherStuck = 0 } = transfers ?? {}
  return {
    switchesOn: switches.on,
    stopChangedAt: switches.stopChangedAt,
    switchChangedAt: switches.changedAt,
    failingJobs: await db.select().from(failingJobs).orderBy(failingJobs.name),
    lastLookAt,
    scheduledRunAt: watch.scheduledRunAt,
    watchingSince: watch.watchingSince,
    flows: flows as Record<Flow, FlowReading>,
    waiting: {
      // One that is stuck and not parked has no time to go by, so it is
      // told at once
      transfers: waits(
        parked + otherStuck,
        otherStuck > 0 ? null : oldestParkedAt
      ),
      orders: waits(overview.orders?.stuck),
      conversions: waits(overview.conversions?.stuck),
      holds: waits(holds?.open, holds?.oldestAt),
      travel_rule: waits(
        travelRuleReviews?.waiting,
        travelRuleReviews?.oldestAt
      ),
      approvals: waits(approvals?.waiting, approvals?.oldestAt),
      breaks: waits(reconciliation?.openBreaks, reconciliation?.oldestAt),
    },
    deadEvents: overview.outbox?.dead ?? 0,
    oldestDueAt: await oldestDueAt(db, pausedTypes),
    statements: { problem, lastSequence },
    ledger: [
      ...(watch.ledgerAddsUp ? [] : (['does_not_add_up'] as const)),
      ...(overview.ledger?.stuck ? (['stores_differ'] as const) : []),
      ...((await isLedgerThere()) ? [] : (['unreachable'] as const)),
    ],
    ledgerProof: await readProof(db, watch),
  }
}
