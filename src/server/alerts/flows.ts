import 'server-only'

import { and, eq, sql, type SQL } from 'drizzle-orm'
import { alias, type AnyPgColumn, type PgTable } from 'drizzle-orm/pg-core'

import type { Flow } from '~domain/alerts/checks'
import {
  batchDaysOf,
  comesInBatches,
  QUIET_WINDOWS,
  SHIFTS_HOURS,
  STEP_MINUTES,
  WEEKS_BACK,
  type FlowReading,
  type FlowWindow,
} from '~domain/alerts/quiet'
import type { TransferKind, TransferRail } from '~domain/transfers/transfer'
import type { Executor } from '~server/db/client'
import { conversions, orderFills, transfers } from '~server/db/schema'

/** Where it shows that money came through a flow, and when. */
interface FlowSource {
  table: PgTable
  /** When the app learned of it, on its own clock. */
  at: AnyPgColumn | SQL
  where?: SQL
  /** Which of those rows count, when not all do. */
  counted?: SQL
}

const settled = (kind: TransferKind, rail: TransferRail): FlowSource => ({
  table: transfers,
  // Kept when the bank takes it back later: it did come through
  at: transfers.settledAt,
  where: and(eq(transfers.kind, kind), eq(transfers.rail, rail)),
})

const earlier = alias(orderFills, 'earlier')

const SOURCES: Record<Flow, FlowSource> = {
  bank_deposits: settled('deposit', 'bank'),
  bank_withdrawals: settled('withdrawal', 'bank'),
  chain_sends: settled('withdrawal', 'chain'),
  share_orders: {
    table: orderFills,
    // Not when it filled: a broker can tell of a fill long after
    at: orderFills.createdAt,
    // Only the first of an order: one that fills in 20 parts is no busy day
    counted: sql`NOT EXISTS (
      SELECT 1 FROM ${orderFills} AS ${sql.identifier('earlier')}
       WHERE ${earlier.orderId} = ${orderFills.orderId}
         AND (${earlier.createdAt}, ${earlier.id})
           < (${orderFills.createdAt}, ${orderFills.id}))`,
  },
  conversions: {
    table: conversions,
    at: sql`coalesce(${conversions.confirmedAt}, ${conversions.updatedAt})`,
    where: sql`${conversions.state} = 'confirmed'`,
  },
}

const HOUR = 60 * 60_000
const DAYS_BACK = WEEKS_BACK * 7
const STEPS_AN_HOUR = 60 / STEP_MINUTES

/**
 * Always hours, never days or weeks: those would go by the time zone of the
 * database, and be an hour off after its clocks have changed.
 */
const hours = (count: number) => sql`make_interval(hours => ${count}::int)`
const time = (at: Date) => sql`${at.toISOString()}::timestamptz`

/** How many hours before a moment, and after it, the windows of a week reach. */
const REACH = {
  before:
    Math.max(...QUIET_WINDOWS.map((window) => window.hours)) -
    Math.min(...SHIFTS_HOURS),
  after: Math.max(...SHIFTS_HOURS),
}

/**
 * What each window of a flow had in the weeks before `until`, and in how many
 * steps (quiet.ts says how they are counted). It reads the rows of about a day
 * in each week, from the index on the time.
 */
async function readWindows(
  db: Executor,
  { table, at, where, counted }: FlowSource,
  until: Date
): Promise<FlowWindow[]> {
  // A step has the number of steps from its end back to the end of the week.
  // One after that has a number below zero
  const inWindow = (length: number, shift: number) =>
    sql`step.number >= ${-shift * STEPS_AN_HOUR}::int
        AND step.number < ${(length - shift) * STEPS_AN_HOUR}::int`
  const fewest = (count: SQL, length: number) =>
    sql`least(${sql.join(
      SHIFTS_HOURS.map(
        (shift) =>
          sql`coalesce(${count} FILTER (WHERE ${inWindow(length, shift)}), 0)`
      ),
      sql`, `
    )})::int`
  const { rows } = await db.execute<Record<string, number>>(sql`
    WITH week AS (
      SELECT back, ${time(until)} - make_interval(hours => 7 * 24 * back) AS until
        FROM generate_series(1, ${WEEKS_BACK}::int) AS back
    ), step AS (
      SELECT week.back, count(*) AS came,
             floor(extract(epoch FROM week.until - ${at})
                   / ${STEP_MINUTES * 60}::int) AS number
        FROM week
        JOIN ${table} ON ${and(
          sql`${at} > week.until - ${hours(REACH.before)}`,
          sql`${at} <= week.until + ${hours(REACH.after)}`,
          where,
          counted
        )}
       GROUP BY week.back, number
    )
    SELECT ${sql.join(
      QUIET_WINDOWS.flatMap(({ hours: length }) => [
        sql`${fewest(sql`sum(step.came)`, length)} AS ${sql.identifier(`came${length}`)}`,
        sql`${fewest(sql`count(step.came)`, length)} AS ${sql.identifier(`steps${length}`)}`,
      ]),
      sql`, `
    )}
      FROM week LEFT JOIN step USING (back)
     GROUP BY back
     ORDER BY back
  `)
  return QUIET_WINDOWS.map((window) => ({
    ...window,
    before: rows.map((week) => week[`came${window.hours}`]),
    steps: rows.map((week) => week[`steps${window.hours}`]),
  }))
}

/**
 * Whether a batch came in these windows on each day of the last four weeks.
 * It looks for one row in each, and reads no more than that.
 */
async function readBatchDays(
  db: Executor,
  { table, at, where }: FlowSource,
  windows: readonly FlowWindow[],
  until: Date
): Promise<FlowWindow[]> {
  const isAnyIn = (from: number, to: number) =>
    sql`EXISTS (SELECT 1 FROM ${table} WHERE ${and(
      sql`${at} > day.until + ${hours(from)}`,
      sql`${at} <= day.until + ${hours(to)}`,
      where
    )})`
  const { rows } = await db.execute<Record<string, boolean>>(sql`
    SELECT ${isAnyIn(-12, 12)} AS is_open, ${sql.join(
      windows.map(
        ({ hours: length }) =>
          sql`${and(
            ...SHIFTS_HOURS.map((shift) => isAnyIn(shift - length, shift))
          )} AS ${sql.identifier(`came${length}`)}`
      ),
      sql`, `
    )}
      FROM (
        SELECT back, ${time(until)} - make_interval(hours => 24 * back) AS until
          FROM generate_series(1, ${DAYS_BACK}::int) AS back
      ) AS day
     ORDER BY day.back
  `)
  return windows.map((window) => ({
    ...window,
    days: batchDaysOf(
      rows.map((day) => ({
        isThere: day[`came${window.hours}`],
        isOpen: day.is_open,
      }))
    ),
  }))
}

/** How a flow stands, for the rule in quiet.ts, and when the last one came. */
export async function readFlow(
  db: Executor,
  flow: Flow,
  { now, until }: { now: Date; until: Date }
): Promise<FlowReading> {
  const source = SOURCES[flow]
  const all = await readWindows(db, source, until)
  const inBatches = all.filter(
    (window) => window.batchesQuietAfterHours !== null && comesInBatches(window)
  )
  const withDays =
    inBatches.length > 0
      ? await readBatchDays(db, source, inBatches, until)
      : []
  // Not further back than the weeks above: in a flow that nobody uses,
  // the search for its last one would read all the others
  const oldest = new Date(+until - (DAYS_BACK + 7) * 24 * HOUR)
  const { table, at, where } = source
  const [last] = await db
    .select({
      at: sql<Date | null>`max(${at})`.mapWith(transfers.settledAt),
    })
    .from(table)
    .where(and(sql`${at} > ${time(oldest)}`, sql`${at} <= ${time(now)}`, where))

  return {
    windows: all.map(
      (window) => withDays.find(({ hours }) => hours === window.hours) ?? window
    ),
    lastAt: last.at,
    until,
  }
}
