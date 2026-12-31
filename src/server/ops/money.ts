import 'server-only'

import {
  and,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import type { Permission } from '~domain/authz/permissions'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { holdsPermission } from '~domain/ops/gate'
import { inCents, moneyWindow, type MoneyWindow } from '~domain/ops/money-days'
import type { Executor } from '~server/db/client'
import { reconBreaks, screeningHolds, transfers } from '~server/db/schema'
import { breakDifference, breakVisible } from '~server/reconciliation/ops-read'

import { notOwnedBy } from './own-records'

/**
 * The figures of money on the home of the ops console, each next to what
 * it was at the same time yesterday, and what came in and went out on
 * each of the last days.
 *
 * - **In and out.** A transfer counts on the day it settled: a deposit
 *   came in, a withdrawal went out. When it came back after that, it
 *   counts the other way on the day it did. So a day that is over never
 *   changes, and today is the last day of the chart.
 * - **Held** is what the open screening holds stop.
 * - **The difference with the bank** is what the open breaks come to,
 *   each by its size: one above zero and one below do not cancel out.
 *
 * Everything is in dollars, and one ACUSD counts as one (inCents).
 *
 * Nothing about the person asking is in any figure, now or yesterday, as
 * in the counts next to them (own-records.ts). A figure with something of
 * theirs in it would tell them, next to a list that leaves it out, that
 * their own money is held or does not agree. And each figure is there
 * only for a role that reads its area.
 */

/** The read permission each figure needs, next to opening the console. */
export const MONEY_PERMISSIONS = {
  settled: 'ops:transfers:read',
  held: 'ops:holds:read',
  difference: 'ops:recon:read',
} as const satisfies Record<string, Permission>

interface InAndOut {
  in: string
  out: string
}
interface Level {
  now: string
  yesterday: string
}

export interface OpsMoney {
  settled?: {
    today: InAndOut
    /** Yesterday, up to the same time. */
    yesterday: InAndOut
    /** The oldest first. The last one is today. */
    days: (InAndOut & { day: string })[]
  }
  held?: Level
  difference?: Level & { breaks: number }
}

const dollars = (cents: bigint) => formatDecimal(cents, ASSETS.USD.scale)

type Direction = keyof InAndOut

/**
 * What moved in the window, by day, direction and asset: all of it, and
 * the part up to the time of day it is now.
 */
async function movedByDay(
  db: Executor,
  viewerId: string,
  { from }: MoneyWindow,
  now: Date
) {
  const t = transfers
  const movements = (
    at: AnyPgColumn,
    [ofDeposit, ofWithdrawal]: [Direction, Direction],
    where: SQL | undefined
  ) =>
    db
      .select({
        at: sql<Date>`${at}`.as('moved_at'),
        direction:
          sql<Direction>`case ${t.kind} when 'deposit' then ${ofDeposit}::text else ${ofWithdrawal}::text end`.as(
            'direction'
          ),
        asset: sql<string>`${t.asset}`.as('moved_asset'),
        amount: sql<bigint>`${t.amount}`.as('moved_amount'),
      })
      .from(t)
      .where(
        and(
          gte(at, from),
          lte(at, now),
          where,
          notOwnedBy(viewerId, t.customerId)
        )
      )
  const moved = movements(t.settledAt, ['in', 'out'], undefined)
    // It had arrived, and came back later
    .unionAll(
      movements(
        t.completedAt,
        ['out', 'in'],
        and(eq(t.state, 'returned'), isNotNull(t.settledAt))
      )
    )
    .as('moved')

  const day = sql`date_trunc('day', ${moved.at}, 'UTC')`
  const timeOfDay = sql`${now.toISOString()}::timestamptz - date_trunc('day', ${now.toISOString()}::timestamptz, 'UTC')`
  return db
    .select({
      day: sql<string>`to_char(${day} at time zone 'UTC', 'YYYY-MM-DD')`,
      direction: moved.direction,
      asset: moved.asset,
      all: sql<bigint>`sum(${moved.amount})`.mapWith(t.amount),
      byNow:
        sql<bigint>`coalesce(sum(${moved.amount}) filter (where ${moved.at} - ${day} <= ${timeOfDay}), 0)`.mapWith(
          t.amount
        ),
    })
    .from(moved)
    .groupBy(day, moved.direction, moved.asset)
}

async function settledMoney(
  db: Executor,
  viewerId: string,
  now: Date
): Promise<NonNullable<OpsMoney['settled']>> {
  const window = moneyWindow(now)
  const rows = await movedByDay(db, viewerId, window, now)
  const cents = (day: string, direction: Direction, part: 'all' | 'byNow') =>
    rows
      .filter((row) => row.day === day && row.direction === direction)
      .reduce((sum, row) => sum + inCents(row.asset, row[part]), 0n)
  const on = (day: string, part: 'all' | 'byNow'): InAndOut => ({
    in: dollars(cents(day, 'in', part)),
    out: dollars(cents(day, 'out', part)),
  })
  const [yesterday, today] = window.days.slice(-2)
  return {
    today: on(today, 'all'),
    yesterday: on(yesterday, 'byNow'),
    days: window.days.map((day) => ({ day, ...on(day, 'all') })),
  }
}

/** "It was there at this time", for something that begins and may end. */
const thereAt = (begins: AnyPgColumn, ends: AnyPgColumn, at: Date): SQL =>
  and(lte(begins, at), or(isNull(ends), gt(ends, at)))!

async function heldMoney(
  db: Executor,
  viewerId: string,
  now: Date
): Promise<Level> {
  const t = screeningHolds
  const at = (time: Date) =>
    sql<bigint>`coalesce(sum(${t.amount}) filter (where ${thereAt(t.createdAt, t.decidedAt, time)}), 0)`.mapWith(
      t.amount
    )
  const { thisTimeYesterday } = moneyWindow(now)
  const rows = await db
    .select({
      asset: t.asset,
      now: sql<bigint>`coalesce(sum(${t.amount}) filter (where ${eq(t.state, 'open')}), 0)`.mapWith(
        t.amount
      ),
      yesterday: at(thisTimeYesterday),
    })
    .from(t)
    .where(
      and(
        or(eq(t.state, 'open'), gt(t.decidedAt, thisTimeYesterday)),
        notOwnedBy(viewerId, t.customerId)
      )
    )
    .groupBy(t.asset)
  const total = (when: 'now' | 'yesterday') =>
    rows.reduce((sum, row) => sum + inCents(row.asset, row[when]), 0n)
  return { now: dollars(total('now')), yesterday: dollars(total('yesterday')) }
}

async function openDifference(
  db: Executor,
  viewerId: string,
  now: Date
): Promise<NonNullable<OpsMoney['difference']>> {
  const t = reconBreaks
  const total = (where: SQL) =>
    sql<bigint>`coalesce(sum(abs(${breakDifference})) filter (where ${where}), 0)`.mapWith(
      transfers.amount
    )
  const { thisTimeYesterday } = moneyWindow(now)
  const [row] = await db
    .select({
      now: total(eq(t.state, 'open')),
      yesterday: total(thereAt(t.openedAt, t.endedAt, thisTimeYesterday)),
      breaks:
        sql<number>`count(*) filter (where ${eq(t.state, 'open')})`.mapWith(
          Number
        ),
    })
    .from(t)
    .where(
      and(
        or(eq(t.state, 'open'), gt(t.endedAt, thisTimeYesterday)),
        breakVisible(viewerId)
      )
    )
  // The bank's account is in dollars, so its cents are the sum's
  return {
    now: dollars(row.now),
    yesterday: dollars(row.yesterday),
    breaks: row.breaks,
  }
}

/**
 * The figures this viewer may read, at `now`, the app's clock. Give it a
 * snapshot (readSnapshot), so that they are all of one moment.
 */
export async function opsMoney(
  db: Executor,
  input: { viewerId: string; permissions: readonly Permission[]; now: Date }
): Promise<OpsMoney> {
  const { viewerId, permissions, now } = input
  const reads = (figure: keyof typeof MONEY_PERMISSIONS) =>
    holdsPermission(permissions, MONEY_PERMISSIONS[figure])
  return {
    ...(reads('settled') && {
      settled: await settledMoney(db, viewerId, now),
    }),
    ...(reads('held') && { held: await heldMoney(db, viewerId, now) }),
    ...(reads('difference') && {
      difference: await openDifference(db, viewerId, now),
    }),
  }
}
