import { isNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { FLOWS } from '~domain/alerts/checks'
import { judgeFlow } from '~domain/alerts/quiet'
import { readFlow } from '~server/alerts/flows'
import { provisionUser } from '~server/auth/better-auth/provision'
import { withTx } from '~server/db/client'
import { alerts } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { newWorkerId, runBackgroundWork } from '~server/work'
import { purgeExpiredRows } from '~server/work/purge'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { seedDemoWorld, worldTimeline } from './index'

// The past of the world once it is there: when its rows are from, and that
// nothing which looks back takes it for something to act on. The tests go
// on from one another, through the day after the reset.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

const now = new Date('2026-12-03T04:00:00.000Z')
const { cleanDay, opened } = worldTimeline(now)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

let t: TestDb
/** Where the clock of the world stopped. */
let endedAt: Date
/** The app's clock, in the hours after the reset. */
let clock = now

beforeAll(async () => {
  t = await createTestDb()
  const { auth } = createTestAuth(t)
  ;({ endedAt } = await withTx(t.db, (tx) =>
    seedDemoWorld(tx, {
      now,
      provision: (db, input) => provisionUser(auth, db, input),
    })
  ))
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

async function rows<Row extends Record<string, unknown>>(
  query: ReturnType<typeof sql>
) {
  return (await t.db.execute<Row>(query)).rows
}

/** Every record of the past as it stands, with what background work did to it. */
const recordsOfThePast = () =>
  rows(sql`
    select to_jsonb(r) as record,
           (select count(*)::int from outbox_events e where e.aggregate_id = r.id::text) as events
      from (
        select id, created_at, state, version, attempt, updated_at from transfers
        union all select id, created_at, state, version, attempt, updated_at from orders
        union all select id, created_at, state, version, attempt, updated_at from conversions
        union all select transfer_id, created_at, state, version, steps, updated_at from travel_rule_records
      ) r
     where r.created_at < ${cleanDay.toISOString()}::timestamptz
     order by r.created_at, r.id`)

describe('the past of the demo world', () => {
  it('leads up to a few minutes before it is built, with a minute to spare', () => {
    const { recent, roundMs } = worldTimeline(now)
    expect(endedAt.getTime()).toBeGreaterThan(recent.getTime() + 2 * roundMs)
    expect(now.getTime() - endedAt.getTime()).toBeGreaterThanOrEqual(MINUTE)
  })

  it('is dated as it happened in every log, and in the order it happened', async () => {
    const logs = [
      ['ledger_entries', 'created_at'],
      ['state_transitions', 'created_at'],
      ['audit_log', 'at'],
      ['outbox_events', 'created_at'],
    ] as const
    for (const [table, column] of logs) {
      const at = sql.identifier(column)
      const [log] = await rows<{
        first: string
        last: string
        days: number
        backwards: number
      }>(sql`
        select min(at) as first, max(at) as last,
               count(distinct (at at time zone 'utc')::date)::int as days,
               count(*) filter (where at < before)::int as backwards
          from (select ${at} as at, lag(${at}) over (order by id) as before
                  from ${sql.identifier(table)}) t`)
      expect(new Date(log.first) >= opened, table).toBe(true)
      expect(new Date(log.last) <= endedAt, table).toBe(true)
      // On about every second day of the three months somebody did something
      expect(log.days, table).toBeGreaterThan(40)
      expect(log.backwards, table).toBe(0)
    }
    // What the console lists by the time of the posting
    const [journals] = await rows<{ n: number }>(sql`
      select count(distinct (posted_at at time zone 'utc')::date)::int as n
        from ledger_journals`)
    expect(journals.n).toBeGreaterThan(40)
  })

  it('shows more than one customer in the console, in every thirty days of it', async () => {
    const periods = await rows<{ customers: number }>(sql`
      select count(distinct customer_id)::int as customers
        from (select customer_id, created_at,
                     min(created_at) over () as first from transfers) t
       where created_at < first + interval '90 days'
       group by floor(extract(epoch from created_at - first) / (30 * 86400))`)
    expect(periods).toHaveLength(3)
    for (const { customers } of periods) {
      expect(customers).toBeGreaterThanOrEqual(3)
    }
  })

  it('is left alone by background work and the clean-up, all through the next day', async () => {
    const before = await recordsOfThePast()
    expect(before.length).toBeGreaterThan(55)
    for (const hours of [0.02, 0.3, 1, 2, 6, 12, 18, 23]) {
      clock = new Date(now.getTime() + hours * HOUR)
      const run = await runBackgroundWork(t.db, {
        budgetMs: 60_000,
        workerId: newWorkerId('test'),
        isScheduled: true,
        now: () => clock,
      })
      expect(run).toMatchObject({ failed: 0, outOfTime: false })
      expect(await purgeExpiredRows(t.db, clock)).toMatchObject({
        businessApplications: 0,
        travelRuleNames: 0,
      })
    }
    expect(await recordsOfThePast()).toEqual(before)
  }, 60_000)

  it('makes no flow look as if it had stopped, and opens no alert but the four of the queues', async () => {
    // The watch looked at every one of the hours above
    const open = await t.db.select().from(alerts).where(isNull(alerts.closedAt))
    expect(
      open.map(({ check, subject }) => `${check}:${subject}`).sort()
    ).toEqual([
      'money_waiting:conversions',
      'money_waiting:orders',
      'money_waiting:transfers',
      'work_failed:events',
    ])

    // Nor would it at any other hour. The flows have a past to look back on
    for (const flow of FLOWS) {
      for (let hour = 0; hour <= 36; hour += 1) {
        const until = new Date(now.getTime() + hour * HOUR)
        const reading = await readFlow(t.db, flow, { now: until, until })
        expect(reading.lastAt, flow).not.toBeNull()
        expect(judgeFlow(reading).status, `${flow} after ${hour} h`).toBe(
          'too_few'
        )
      }
    }
  }, 60_000)
})
