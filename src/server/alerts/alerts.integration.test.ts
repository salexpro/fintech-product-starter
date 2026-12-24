import { eq, isNull, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { FLOWS, type Flow } from '~domain/alerts/checks'
import { QUIET_WINDOWS, SHIFTS_HOURS } from '~domain/alerts/quiet'
import { ALERT_TIMINGS } from '~domain/alerts/timings'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
  type OutboxStatus,
} from '~domain/outbox/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { siteConfig } from '~lib/site'
import { withTx } from '~server/db/client'
import {
  alertMessages,
  alerts,
  alertWatch,
  conversions,
  failingJobs,
  ledgerBalances,
  orderFills,
  outboxEvents,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import type { sendWebhook } from '~server/integrations/send'
import { ledgerSweeper } from '~server/ledger/sweeper'
import { append } from '~server/outbox/append'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { alertsProvider, type AlertMessage } from '~server/providers/alerts'
import { ProviderError } from '~server/providers/errors'
import { setSwitch } from '~server/system/switches'
import { runBackgroundWork } from '~server/work/run'
import { createSweeperRegistry } from '~server/work/sweepers'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { onPostgres } from '~test/setup/test-ledger'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { parkedTestDeposit } from '~test/setup/test-transfer'

import { runWatch } from '.'
import { readFlow } from './flows'
import { endScheduledRun } from './outside'
import { proveLedger } from './proof'
import { sendMessages } from './send'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const WEEK = 7 * 24 * HOUR
const HEARTBEAT = 'https://watch.example.org/ping/secret-of-the-watcher'

/** Most of these runs follow a request. That the schedule is late is a test of its own. */
const TIMINGS = { ...ALERT_TIMINGS, scheduleLateMs: 52 * WEEK }

let t: TestDb
let customerId: string

/** The app's clock. Each test moves it forward. */
let clock: Date
const later = (ms: number) => {
  clock = new Date(+clock + ms)
}

/** What reached the channel, in the order it came. */
let told: AlertMessage[]
let isChannelUp: boolean

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  customerId = (await createTestCustomer(t)).id
})
afterAll(() => t.close())

beforeEach(async () => {
  await t.db.execute(
    sql`TRUNCATE alert_messages, alerts, alert_watch, failing_jobs, outbox_events, transfers, orders, conversions, system_switches CASCADE`
  )
  clock = new Date()
  told = []
  isChannelUp = true
  alertsProvider.override({
    async send(message) {
      if (!isChannelUp) {
        throw new ProviderError({ code: 'HTTP_404', retryable: true })
      }
      told.push(message)
    },
  })
  setRouteRuntime({
    db: t.db,
    now: () => clock,
    alertTimings: TIMINGS,
    heartbeatUrl: undefined,
  })
  // Failures are logged on purpose in here
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  alertsProvider.override(undefined)
  setRouteRuntime(undefined)
  vi.restoreAllMocks()
})

const watch = () =>
  runWatch(t.db, { now: clock, workerId: 'test', budgetMs: 5_000 })

const HALF_AN_HOUR = 30 * MINUTE

const stop = (value: boolean) =>
  setSwitch(t.db, {
    key: OUTBOX_PAUSED_SWITCH,
    value,
    actor: { type: 'operator', id: 'op_morgan' },
  })

const kinds = () => told.map(({ kind }) => kind)
const openAlerts = () =>
  t.db.select().from(alerts).where(isNull(alerts.closedAt))

/** Deposits from a bank that settled at these times, straight in the table. */
const settledDeposits = (times: readonly Date[]) =>
  t.db
    .insert(transfers)
    .values(
      times.map((at) => ({
        customerId,
        kind: 'deposit' as const,
        rail: 'bank' as const,
        asset: 'USD',
        amount: 10_00n,
        state: 'settled' as const,
        fundingSourceId: 'fs_demo_checking',
        createdAt: at,
        completedAt: at,
        settledAt: at,
      }))
    )
    .returning({ id: transfers.id })

describe('an alert about the emergency stop', () => {
  it('gets out while the stop holds everything else back', async () => {
    const handled = vi.fn(async () => {})
    await append(t.db, {
      aggregateType: 'thing',
      aggregateId: 'one',
      type: 'test.step',
      key: '1',
    })
    await stop(true)
    const work = () =>
      runBackgroundWork(t.db, {
        budgetMs: 5_000,
        workerId: `test:${crypto.randomUUID()}`,
        handlers: createHandlerRegistry().register('test.step', handled),
        sweepers: createSweeperRegistry(),
      })

    later(29 * MINUTE)
    expect(await work()).toMatchObject({ stopped: true, alerts: { opened: 0 } })
    later(6 * MINUTE)
    expect(await work()).toMatchObject({
      stopped: true,
      alerts: { status: 'done', opened: 1, sent: 1 },
    })

    expect(handled).not.toHaveBeenCalled()
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ kind: 'opened', severity: 'now' })
    expect(told[0].text).toMatch(/^Now: Background work is stopped\./)

    // And the work goes on where it was once the stop is off
    await stop(false)
    await work()
    expect(handled).toHaveBeenCalledOnce()
  })

  it('is one alert, told once, however many runs look at the same moment', async () => {
    await stop(true)
    later(HOUR)
    const runs = await Promise.all(Array.from({ length: 12 }, () => watch()))
    expect(new Set(runs.map(({ status }) => status))).toEqual(new Set(['done']))
    expect(runs.reduce((sum, run) => sum + run.opened, 0)).toBe(1)
    expect(told).toHaveLength(1)
    expect(await openAlerts()).toHaveLength(1)
    expect(told[0].alertId).toBe((await openAlerts())[0].id)
  })

  it('is left to the run that is looking, and the others do not wait for it', async () => {
    await watch()
    await stop(true)
    later(HOUR)
    await withTx(t.db, async (tx) => {
      await tx.select().from(alertWatch).for('update')
      const waited = new Promise((resolve) =>
        setTimeout(resolve, 2_000, 'it waited')
      )
      expect(await Promise.race([watch(), waited])).toMatchObject({
        status: 'done',
        opened: 0,
      })
    })
    expect(await watch()).toMatchObject({ opened: 1 })
  })

  it('is said again until it is over, and then once more', async () => {
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    later(30 * MINUTE)
    await watch()
    expect(kinds()).toEqual(['opened', 'reminder'])
    expect(told[1].text).toMatch(/Nobody has taken it/)

    await stop(false)
    later(5 * MINUTE)
    await watch()
    later(5 * MINUTE)
    await watch()
    // Off for ten minutes by now, and found so for five
    expect(kinds()).toEqual(['opened', 'reminder'])
    later(5 * MINUTE)
    expect(await watch()).toMatchObject({ closed: 1, sent: 1 })
    expect(kinds()).toEqual(['opened', 'reminder', 'closed'])
    expect(told[2].text).toMatch(
      /^Over after 45 minutes\. Background work runs again\./
    )
    expect(await openAlerts()).toEqual([])
  })

  it('is not over because somebody set the stop again', async () => {
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    // Off and on again between two looks. Its time in the table starts anew
    later(6 * MINUTE)
    await stop(false)
    later(MINUTE)
    await stop(true)
    for (let looks = 0; looks < 4; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    expect(kinds()).toEqual(['opened'])
    expect(await openAlerts()).toHaveLength(1)
  })

  it('is not over at once for a run that read its clock a moment earlier', async () => {
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    await stop(false)
    later(5 * MINUTE)
    const earlier = clock
    later(20)
    const lookedAt = clock
    await watch()
    clock = earlier
    await watch()
    expect(kinds()).toEqual(['opened'])
    expect(await openAlerts()).toHaveLength(1)
    // It did not even look, since somebody has a moment ago
    expect(await t.db.select().from(alertWatch)).toMatchObject([
      { checkedAt: lookedAt },
    ])
  })

  it('does not move its version while there is nothing new', async () => {
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    const [before] = await openAlerts()
    for (let looks = 0; looks < 4; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    expect(await openAlerts()).toEqual([before])
  })
})

describe('the watch', () => {
  it('looks every few minutes at most, whatever calls it', async () => {
    await watch()
    const checkedAt = async () =>
      (await t.db.select().from(alertWatch))[0].checkedAt
    const first = await checkedAt()
    later(5 * MINUTE - 1)
    await watch()
    expect(await checkedAt()).toEqual(first)
    later(1)
    await watch()
    expect(await checkedAt()).toEqual(clock)
  })

  it('is not blinded by a run whose clock was a day ahead', async () => {
    const right = clock
    later(24 * HOUR)
    await watch()
    clock = right
    await stop(true)
    later(HALF_AN_HOUR)
    expect(await watch()).toMatchObject({ opened: 1 })
  })

  it('tells that money waits, and not how much of whose', async () => {
    // Everybody reads the same message, also the customer who works here
    const parkedAt = new Date(+clock - 2 * HOUR)
    await parkedTestDeposit(t, { customerId, parkedAt })
    await watch()
    const [alert] = await openAlerts()
    expect(alert).toMatchObject({
      check: 'money_waiting',
      subject: 'transfers',
      since: null,
      facts: {},
    })
    expect(told[0].text).toBe(
      `Today: Transfers wait for a person.
At least one is parked or stuck, and does not go on by itself.
Open each one. Its page says what holds it and what to do.
${new URL('/ops/alerts', siteConfig.url).href}`
    )
  })

  it('is about the records of everyone, whatever they are called', async () => {
    // The home leaves out the records of the person looking. Here nobody is
    const operator = await createTestCustomer(t, { userId: 'system' })
    await parkedTestDeposit(t, {
      customerId: operator.id,
      parkedAt: new Date(+clock - 2 * HOUR),
    })
    await watch()
    expect(told).toHaveLength(1)
  })

  it('says at once when there is much more of what is known', async () => {
    const park = (count: number) =>
      Promise.all(
        Array.from({ length: count }, () =>
          parkedTestDeposit(t, {
            customerId,
            parkedAt: new Date(+clock - 2 * HOUR),
          })
        )
      )
    await park(1)
    await watch()
    later(5 * MINUTE)
    await park(9)
    await watch()
    expect(kinds()).toEqual(['opened'])
    later(5 * MINUTE)
    await park(1)
    await watch()
    expect(kinds()).toEqual(['opened', 'reminder'])
    expect(told[1].text).toMatch(
      /^Worse after 10 minutes: Transfers wait for a person\./
    )
    // And not again until it has grown as much once more
    later(5 * MINUTE)
    await park(5)
    await watch()
    expect(kinds()).toEqual(['opened', 'reminder'])
  })

  it('says at once that there are more after those before were dealt with', async () => {
    const park = async (count: number) => {
      const parkedAt = new Date(+clock - 2 * HOUR)
      for (let made = 0; made < count; made += 1) {
        await parkedTestDeposit(t, { customerId, parkedAt })
      }
    }
    const dealWithAllBut = (left: number) =>
      t.db.execute(sql`
        DELETE FROM transfers WHERE id NOT IN (
          SELECT id FROM transfers ORDER BY id LIMIT ${left})`)
    const next = async () => {
      later(5 * MINUTE)
      await watch()
    }
    await park(30)
    await watch()
    await dealWithAllBut(1)
    await next()
    await park(30)
    await next()
    expect(kinds()).toEqual(['opened', 'reminder'])
    // Also when none was left for a moment
    await dealWithAllBut(0)
    await next()
    await park(30)
    await next()
    expect(kinds()).toEqual(['opened', 'reminder', 'reminder'])
  })

  it('tells of a transfer whose answers cannot be read', async () => {
    const [{ id }] = await settledDeposits([clock])
    await t.db
      .update(transfers)
      .set({ failureReason: TRANSFER_REASONS.status_unreadable })
      .where(eq(transfers.id, id))
    await watch()
    expect(await openAlerts()).toMatchObject([
      { check: 'money_waiting', subject: 'transfers' },
    ])
  })

  it('does not go by a pause of a step that is no longer there', async () => {
    await setSwitch(t.db, {
      key: handlerPausedSwitch('thing.renamed'),
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    later(HOUR)
    await watch()
    expect(told).toEqual([])
  })

  it('ends what another version of the app found, and goes on with the rest', async () => {
    const tomorrow = new Date(+clock + 24 * HOUR)
    await t.db.insert(alerts).values({
      check: 'money_waiting',
      subject: 'refunds',
      facts: {},
      // By a run whose clock was ahead, on top
      openedAt: tomorrow,
      remindAt: tomorrow,
    })
    await stop(true)
    later(HALF_AN_HOUR)
    expect(await watch()).toMatchObject({ status: 'done', opened: 1 })
    later(10 * MINUTE)
    expect(await watch()).toMatchObject({ status: 'done', closed: 1 })
    expect(told.at(-1)?.text).toMatch(
      /This version of the app does not watch it\./
    )
    expect(await openAlerts()).toMatchObject([{ check: 'work_stopped' }])
  })

  it('that fails holds nothing else back, and says so', async () => {
    const handled = vi.fn(async () => {})
    await append(t.db, {
      aggregateType: 'thing',
      aggregateId: 'two',
      type: 'test.step',
      key: '1',
    })
    setRouteRuntime({
      db: t.db,
      now: () => clock,
      get alertTimings(): never {
        throw new Error('broken on purpose')
      },
    })
    const result = await runBackgroundWork(t.db, {
      budgetMs: 5_000,
      workerId: 'test:broken',
      handlers: createHandlerRegistry().register('test.step', handled),
      sweepers: createSweeperRegistry(),
    })
    expect(result.alerts.status).toBe('failed')
    expect(handled).toHaveBeenCalledOnce()
  })

  it('that fails still sends what was written before', async () => {
    isChannelUp = false
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    isChannelUp = true
    later(MINUTE)
    setRouteRuntime({
      db: t.db,
      now: () => clock,
      get alertTimings(): never {
        throw new Error('broken on purpose')
      },
    })
    expect(await watch()).toMatchObject({ status: 'failed', sent: 1 })
    expect(kinds()).toEqual(['opened'])
  })
})

describe('a message', () => {
  it('is tried until the channel takes it, in order, with no pile of reminders', async () => {
    isChannelUp = false
    await stop(true)
    later(HALF_AN_HOUR)
    expect(await watch()).toMatchObject({ opened: 1, sent: 0 })
    const [first] = await t.db.select().from(alertMessages)
    expect(first).toMatchObject({
      attempts: 1,
      sentAt: null,
      lastError: 'HTTP_404',
      nextAttemptAt: new Date(+clock + 30_000),
    })

    // Two reminders would have been due, and then it is over
    for (let half = 0; half < 2; half += 1) {
      later(30 * MINUTE)
      await watch()
    }
    await stop(false)
    for (let looks = 0; looks < 3; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    expect(told).toEqual([])
    expect(await openAlerts()).toEqual([])

    isChannelUp = true
    later(15 * MINUTE)
    expect(await watch()).toMatchObject({ sent: 2 })
    expect(kinds()).toEqual(['opened', 'closed'])
  })

  it('that says it is over never overtakes the one that says it began', async () => {
    isChannelUp = false
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    await stop(false)
    for (let looks = 0; looks < 3; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    later(15 * MINUTE)

    // The channel takes its time with the first, and another run comes by
    let answer = () => {}
    const slow = new Promise<void>((resolve) => (answer = resolve))
    const send = vi.fn(async (message: AlertMessage) => {
      told.push(message)
      await slow
    })
    alertsProvider.override({ send })
    const first = sendMessages(t.db, clock)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(await sendMessages(t.db, clock)).toBe(0)
    answer()
    expect(await first).toBe(2)
    expect(kinds()).toEqual(['opened', 'closed'])
  })

  it('that is urgent goes before the others, however late it was written', async () => {
    isChannelUp = false
    await parkedTestDeposit(t, {
      customerId,
      parkedAt: new Date(+clock - 2 * HOUR),
    })
    await watch()
    await stop(true)
    later(HALF_AN_HOUR)
    isChannelUp = true
    expect(await watch()).toMatchObject({ opened: 1, sent: 2 })
    expect(told.map(({ severity }) => severity)).toEqual(['now', 'today'])
  })

  it('that failed keeps the ones after it for the next run', async () => {
    isChannelUp = false
    await stop(true)
    await parkedTestDeposit(t, {
      customerId,
      parkedAt: new Date(+clock - 2 * HOUR),
    })
    later(HALF_AN_HOUR)
    await watch()
    const rows = await t.db
      .select({ attempts: alertMessages.attempts })
      .from(alertMessages)
      .orderBy(alertMessages.id)
    expect(rows).toEqual([{ attempts: 1 }, { attempts: 0 }])
  })

  it('that is slow takes no time from the work, and the next one waits for the next run', async () => {
    alertsProvider.override({
      async send(message) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        told.push(message)
      },
    })
    // Two problems, so two messages are due at once
    await parkedTestDeposit(t, {
      customerId,
      parkedAt: new Date(+clock - 2 * HOUR),
    })
    const { eventId } = await append(t.db, {
      aggregateType: 'thing',
      aggregateId: 'dead',
      type: 'test.step',
      key: '1',
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.eventId, eventId))

    const budgets: number[] = []
    const work = () =>
      runBackgroundWork(t.db, {
        budgetMs: 400,
        workerId: `test:${crypto.randomUUID()}`,
        handlers: createHandlerRegistry(),
        sweepers: createSweeperRegistry().register({
          name: 'test.sweep',
          run: async (_db, { budgetMs }) => {
            budgets.push(budgetMs)
            return { handled: 0 }
          },
        }),
      })
    expect((await work()).alerts).toMatchObject({ opened: 2, sent: 1 })
    expect((await work()).alerts).toMatchObject({ opened: 0, sent: 1 })
    expect(told).toHaveLength(2)
    // Without the wait for the chat in it
    expect(Math.min(...budgets)).toBeGreaterThan(300)
  })

  it('never has the address of the channel in the log', async () => {
    const log = vi.mocked(console.error)
    isChannelUp = false
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    expect(log).toHaveBeenCalledOnce()
    expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({
      event: 'alerts.message.failed',
      code: 'HTTP_404',
      why: 'HTTP_404',
      attempts: 1,
    })
  })
})

describe('the watcher outside', () => {
  const answered = (outcome: 'delivered' | 'timeout' = 'delivered') =>
    vi.fn<typeof sendWebhook>(async () => ({
      outcome,
      statusCode: outcome === 'delivered' ? 200 : null,
      durationMs: 5,
    }))
  const withWatcher = () =>
    setRouteRuntime({
      db: t.db,
      now: () => clock,
      alertTimings: TIMINGS,
      heartbeatUrl: HEARTBEAT,
    })
  const end = (call: typeof sendWebhook, isWatchWell = true) =>
    endScheduledRun(t.db, { now: clock, isWatchWell }, call)
  const row = async () => (await t.db.select().from(alertWatch))[0]

  it('is called after a scheduled run that went well', async () => {
    withWatcher()
    await watch()
    const call = answered()
    await end(call)
    expect(call).toHaveBeenCalledExactlyOnceWith({
      url: HEARTBEAT,
      headers: {},
      body: '',
    })
    expect(await row()).toMatchObject({
      scheduledRunAt: clock,
      heartbeatAt: clock,
    })
  })

  it('is not called when the watch failed, so its silence tells somebody', async () => {
    withWatcher()
    await watch()
    const call = answered()
    await end(call, false)
    expect(call).not.toHaveBeenCalled()
    // The schedule did come, though
    expect(await row()).toMatchObject({
      scheduledRunAt: clock,
      heartbeatAt: null,
    })
  })

  it('is not called while nobody can be told, and is again once they can', async () => {
    withWatcher()
    isChannelUp = false
    await stop(true)
    later(HALF_AN_HOUR)
    await watch()
    const call = answered()
    // A minute without the channel is a blip
    later(MINUTE)
    await end(call)
    expect(call).toHaveBeenCalledTimes(1)
    later(14 * MINUTE)
    await end(call)
    expect(call).toHaveBeenCalledTimes(1)

    isChannelUp = true
    later(5 * MINUTE)
    await watch()
    await end(call)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('that does not answer fails nothing, and its address is not logged', async () => {
    withWatcher()
    await watch()
    const log = vi.mocked(console.error)
    log.mockClear()
    await end(answered('timeout'))
    expect(await row()).toMatchObject({
      scheduledRunAt: clock,
      heartbeatAt: null,
    })
    expect(log).toHaveBeenCalledOnce()
    expect(String(log.mock.calls[0][0])).not.toContain('watch.example.org')
  })

  it('is not there by default', async () => {
    await watch()
    const call = answered()
    await end(call)
    expect(call).not.toHaveBeenCalled()
  })
})

describe('a job that fails', () => {
  /** A run of the schedule with these jobs, and those that throw in it. */
  const run = (names: string[], failing: string[] = []) => {
    const jobs = createSweeperRegistry()
    for (const name of names) {
      jobs.register({
        name,
        run: async () => {
          if (failing.includes(name)) throw new Error('broken on purpose')
          return { handled: 0 }
        },
      })
    }
    return runBackgroundWork(t.db, {
      budgetMs: 5_000,
      workerId: `test:${crypto.randomUUID()}`,
      handlers: createHandlerRegistry(),
      sweepers: jobs,
    })
  }
  const BOTH = ['test.polls', 'test.other']
  const failed = async () =>
    (await t.db.select().from(failingJobs)).map(({ name }) => name)

  it('is told after half an hour of it, and is over once it works', async () => {
    const since = clock
    for (let runs = 0; runs < 4; runs += 1) {
      await run(BOTH, ['test.polls'])
      expect(told).toEqual([])
      later(9 * MINUTE)
    }
    // Another run at the same time finds the row locked, and nothing to do
    await run(BOTH)
    await run(BOTH, ['test.polls'])
    later(5 * MINUTE)
    await run(BOTH, ['test.polls'])
    expect(await openAlerts()).toMatchObject([
      { check: 'job_failing', subject: 'test.polls', since },
    ])
    expect(told[0].text).toMatch(/^Now: The job test\.polls fails\./)

    later(10 * MINUTE)
    await run(BOTH)
    expect(await failed()).toEqual([])
    for (let looks = 0; looks < 3; looks += 1) {
      later(6 * MINUTE)
      await run(BOTH)
    }
    expect(kinds()).toEqual(['opened', 'closed'])
  })

  it('is over all the same when a run with a wrong clock has noted a failure', async () => {
    const now = clock
    later(24 * HOUR)
    await run(BOTH, ['test.polls'])
    clock = now
    // Told after half an hour, and not half an hour after tomorrow
    for (let runs = 0; runs < 6; runs += 1) {
      await run(BOTH, ['test.polls'])
      later(9 * MINUTE)
    }
    expect(kinds()).toEqual(['opened'])
    const ahead = new Date(+clock + 24 * HOUR)
    await t.db.update(failingJobs).set({ lastAt: ahead })
    await run(BOTH)
    expect(await failed()).toEqual([])
  })

  it('is still failing after a run that did not get to it', async () => {
    await run(BOTH, ['test.polls'])
    later(10 * MINUTE)
    await stop(true)
    await run(BOTH)
    expect(await failed()).toEqual(['test.polls'])
    // It is gone with the job, though
    await stop(false)
    await run(['test.other'])
    expect(await failed()).toEqual([])
  })
})

describe('a schedule that stopped', () => {
  it('is told by the runs that follow requests', async () => {
    setRouteRuntime({
      db: t.db,
      now: () => clock,
      alertTimings: ALERT_TIMINGS,
      heartbeatUrl: undefined,
    })
    const work = (isScheduled: boolean) =>
      runBackgroundWork(t.db, {
        budgetMs: 5_000,
        workerId: `test:${crypto.randomUUID()}`,
        isScheduled,
        handlers: createHandlerRegistry(),
        sweepers: createSweeperRegistry(),
      })
    await work(true)
    const lastRunAt = clock
    later(44 * MINUTE)
    await work(false)
    expect(told).toEqual([])
    later(5 * MINUTE)
    await work(false)
    expect(await openAlerts()).toMatchObject([
      { check: 'schedule_late', since: lastRunAt, facts: { neverRan: false } },
    ])
  })
})

describe('a flow that went quiet', () => {
  /** `perHour` in the hours up to `until`, one after the other. */
  const hours = (until: Date, count: number, perHour: number) =>
    Array.from(
      { length: count * perHour },
      (_, index) => new Date(+until - (index * HOUR) / perHour - 1)
    )

  const reading = (flow: Flow) =>
    readFlow(t.db, flow, { now: clock, until: clock })

  it('is told although nothing failed, and is over once money moves again', async () => {
    // Each week goes on for an hour past the time of day it is now
    const usual = [1, 2, 3, 4].flatMap((back) =>
      hours(new Date(+clock - back * WEEK + HOUR), 26, 20)
    )
    const stoppedAt = new Date(+clock - 90 * MINUTE)
    await settledDeposits([...usual, ...hours(stoppedAt, 23, 20)])
    await watch()
    expect(await openAlerts()).toMatchObject([
      {
        check: 'flow_quiet',
        subject: 'bank_deposits',
        since: new Date(+stoppedAt - 1),
        facts: { hours: 1, before: [20, 20, 20, 20] },
      },
    ])
    expect(told[0].text).toMatch(
      /^Now: Deposits from banks have stopped\.\nNothing has come through since .* UTC\. In the same hour of the last 4 weeks, at least 20, 20, 20 and 20 came through\./
    )

    later(5 * MINUTE)
    await settledDeposits([clock])
    await watch()
    later(10 * MINUTE)
    await watch()
    expect(kinds()).toEqual(['opened', 'closed'])
  })

  it('is not told when somebody turns the stop off while the app looks', async () => {
    const usual = [1, 2, 3, 4].flatMap((back) =>
      hours(new Date(+clock - back * WEEK + HOUR), 26, 20)
    )
    const now = clock
    const stoppedAt = new Date(+now - 2 * HOUR)
    await settledDeposits([...usual, ...hours(stoppedAt, 23, 20)])
    clock = stoppedAt
    await stop(true)
    clock = now
    const isWaiting = sql`
      SELECT 1 FROM pg_locks JOIN pg_database ON pg_database.oid = database
       WHERE NOT granted AND datname = current_database()`
    let looking: ReturnType<typeof watch>
    await withTx(t.db, async (tx) => {
      await tx.execute(sql`LOCK TABLE screening_holds IN ACCESS EXCLUSIVE MODE`)
      looking = watch()
      await vi.waitFor(
        async () =>
          expect((await t.db.execute(isWaiting)).rows).not.toEqual([]),
        5_000
      )
      await stop(false)
    })
    // Its state and its time are of one moment. The deposits were not to
    // come until now
    expect(await looking!).toMatchObject({ status: 'done', opened: 0 })
  })

  it('counts each window to the millisecond, against counting by hand', async () => {
    const random = Array.from(
      { length: 600 },
      () => new Date(+clock - Math.floor(Math.random() * 5 * WEEK))
    )
    /** Where a window of so many hours ends, that many weeks back. */
    const endOf = (back: number, shift: number) =>
      +clock - back * WEEK + shift * HOUR
    // On the edges as well: a window has its end and not its start
    const edges = [1, 2, 3, 4].flatMap((back) =>
      SHIFTS_HOURS.flatMap((shift) => [
        endOf(back, shift),
        endOf(back, shift) + 1,
        ...QUIET_WINDOWS.flatMap(({ hours: length }) => {
          const start = endOf(back, shift) - length * HOUR
          return [start, start + 1]
        }),
      ])
    )
    const all = [...random.map(Number), ...edges, +clock]
    await settledDeposits(all.map((at) => new Date(at)))
    // One that has not happened yet does not count
    await settledDeposits([new Date(+clock + 1)])

    const within = (back: number, length: number, shift: number) => {
      const end = endOf(back, shift)
      return all.filter((at) => at <= end && at > end - length * HOUR)
    }
    /** How many steps of ten minutes, counted back from the end, have any. */
    const stepsOf = (back: number, times: readonly number[]) =>
      new Set(
        times.map((at) => Math.floor((endOf(back, 0) - at) / (10 * MINUTE)))
      ).size
    const fewest = (count: (shift: number) => number) =>
      Math.min(...SHIFTS_HOURS.map(count))
    const { windows, lastAt } = await reading('bank_deposits')
    for (const { hours: length, before, steps } of windows) {
      expect(before).toEqual(
        [1, 2, 3, 4].map((back) =>
          fewest((shift) => within(back, length, shift).length)
        )
      )
      expect(steps).toEqual(
        [1, 2, 3, 4].map((back) =>
          fewest((shift) => stepsOf(back, within(back, length, shift)))
        )
      )
    }
    expect(windows.map(({ hours: length }) => length)).toEqual(
      QUIET_WINDOWS.map(({ hours: length }) => length)
    )
    expect(lastAt).toEqual(clock)
  })

  it('knows on which days a batch came', async () => {
    /** Hours before this time of day at which it came, when not 1.5. */
    const others = new Map([
      [3, 7.5],
      // Later that day, so that day was no holiday
      [11, -3],
      // In time, and not for the window an hour earlier
      [17, 0.5],
    ])
    const holiday = 5
    const came = Array.from({ length: 28 }, (_, index) => index + 1)
      .filter((back) => back !== holiday)
      .map((back) => {
        const before = others.get(back) ?? 1.5
        return new Date(+clock - (back * 24 + before) * HOUR)
      })
    await settledDeposits(came.flatMap((at) => Array<Date>(20).fill(at)))
    const { windows } = await reading('bank_deposits')
    expect(windows).toMatchObject([
      // Three windows of an hour never have the same one
      { hours: 1, before: [0, 0, 0, 0] },
      {
        hours: 3,
        before: [20, 20, 20, 20],
        steps: [1, 1, 1, 1],
        days: { due: 27, missed: 3 },
      },
      { hours: 6, days: { due: 27, missed: 3 } },
      { hours: 12, before: [20, 20, 20, 20] },
      { hours: 24, before: [20, 20, 20, 20] },
    ])
    expect(windows.map(({ days }) => days !== undefined)).toEqual([
      false,
      true,
      true,
      false,
      false,
    ])
  })

  it('counts the same whatever time zone the database is in', async () => {
    // Between the second week back and the third its clocks go forward
    const until = new Date('2026-04-15T12:00:00Z')
    const daily = Array.from(
      { length: 28 },
      (_, index) => new Date(+until - (index + 1) * 24 * HOUR - 90 * MINUTE)
    )
    await settledDeposits(daily.flatMap((at) => Array<Date>(20).fill(at)))
    const readIn = (zone: string) =>
      withTx(t.db, async (tx) => {
        await tx.execute(sql`SELECT set_config('TimeZone', ${zone}, true)`)
        return readFlow(tx, 'bank_deposits', { now: until, until })
      })
    const [, threeHours] = (await readIn('UTC')).windows
    expect(threeHours).toMatchObject({
      before: [20, 20, 20, 20],
      days: { due: 28, missed: 0 },
    })
    expect(await readIn('Europe/Lisbon')).toEqual(await readIn('UTC'))
  })

  it('is not told of silence that lasted while the app was away', async () => {
    const usual = [1, 2, 3, 4].flatMap((back) =>
      hours(new Date(+clock - back * WEEK + 4 * HOUR), 30, 20)
    )
    await settledDeposits([...usual, ...hours(clock, 23, 20)])
    await watch()
    // It asks the bank again after it has looked, so nothing is new yet
    later(2 * HOUR)
    expect(await watch()).toMatchObject({ opened: 0 })
    // Now it has asked, and still nothing came
    later(5 * MINUTE)
    expect(await watch()).toMatchObject({ opened: 1 })
    expect(told[0].text).toContain('Deposits from banks have stopped')
  })

  it('is not told because a run with a wrong clock has looked tomorrow', async () => {
    const usual = [1, 2, 3, 4].flatMap((back) =>
      hours(new Date(+clock - back * WEEK + 26 * HOUR), 52, 20)
    )
    await settledDeposits([...usual, ...hours(clock, 23, 20)])
    await watch()
    const tomorrow = new Date(+clock + 24 * HOUR)
    await t.db
      .update(alertWatch)
      .set({ checkedAt: tomorrow, nextCheckAt: tomorrow })
    later(5 * MINUTE)
    expect(await watch()).toMatchObject({ opened: 0 })
    const [{ checkedAt }] = await t.db.select().from(alertWatch)
    expect(checkedAt).toEqual(clock)
  })

  it('was here before the app slept for six weeks, and is not said to have stopped', async () => {
    const usual = [1, 2, 3, 4].flatMap((back) =>
      hours(new Date(+clock - back * WEEK + HOUR), 26, 20)
    )
    await settledDeposits([...usual, ...hours(clock, 23, 20)])
    await watch()
    later(6 * WEEK)
    await watch()
    const found = (await openAlerts()).map(({ check }) => check)
    expect(found).not.toContain('flow_quiet')
  })

  const lastOf = async (flow: Flow) => (await reading(flow)).lastAt

  it('goes by when the app learned of a fill, however old it is', async () => {
    const order = await placeTestOrder(t, { now: clock, stuck: false })
    await t.db.insert(orderFills).values({
      orderId: order.id,
      quantity: 1n,
      price: 1n,
      amount: 0n,
      executedAt: new Date(+clock - 3 * HOUR),
      createdAt: clock,
      providerFillId: 'fill_told_late',
    })
    expect(await lastOf('share_orders')).toEqual(clock)
  })

  it('counts orders, not the parts they filled in', async () => {
    const orders = [
      await placeTestOrder(t, { now: clock, stuck: false }),
      await placeTestOrder(t, { now: clock, stuck: false }),
    ]
    const createdAt = new Date(+clock - WEEK)
    await t.db.insert(orderFills).values(
      [0, 0, 0, 1].map((order, index) => ({
        orderId: orders[order].id,
        quantity: 1n,
        price: 1n,
        amount: 0n,
        executedAt: createdAt,
        createdAt,
        providerFillId: `part_${index}`,
      }))
    )
    later(2 * HOUR)
    const { windows } = await reading('share_orders')
    expect(windows.at(-1)?.before).toEqual([2, 0, 0, 0])
  })

  it('knows a conversion that was confirmed before its time was kept', async () => {
    const { id } = await submitTestConversion(t, { now: clock, stuck: false })
    const updatedAt = new Date(+clock - 10 * MINUTE)
    await t.db
      .update(conversions)
      .set({ state: 'confirmed', confirmedAt: null, updatedAt })
      .where(eq(conversions.id, id))
    expect(await lastOf('conversions')).toEqual(updatedAt)
  })

  it('keeps the flows apart', async () => {
    await settledDeposits([clock])
    for (const flow of FLOWS) {
      expect(await lastOf(flow)).toEqual(
        flow === 'bank_deposits' ? clock : null
      )
    }
  })
})

describe('work that nothing gets to', () => {
  const HOURS_LATE = 2
  /** Events of one record that were due two hours ago, in this order. */
  const late = async (...events: { type: string; status?: OutboxStatus }[]) => {
    for (const [index, { type, status = 'pending' }] of events.entries()) {
      const { eventId } = await append(t.db, {
        aggregateType: 'thing',
        aggregateId: 'one',
        type,
        key: String(index),
      })
      const nextAttemptAt = new Date(+clock - HOURS_LATE * HOUR)
      await t.db
        .update(outboxEvents)
        .set({ status, nextAttemptAt })
        .where(eq(outboxEvents.eventId, eventId))
    }
  }
  const found = async () => {
    await watch()
    return (await openAlerts()).map(({ check }) => check)
  }
  /** A run that begins here, and does not get to anything. */
  const passBy = async () => {
    await watch()
    later(5 * MINUTE)
  }

  it('is told, also of a type that a release took out', async () => {
    await late({ type: 'thing.renamed' })
    // The first run after a quiet night finds it late, and may well do it
    expect(await found()).toEqual([])
    later(5 * MINUTE)
    expect(await found()).toEqual(['work_behind'])
    expect(told[0].text).toMatch(/^Now: Background work does not get to/)
  })

  it('goes on being told when somebody changes a switch', async () => {
    await late({ type: 'thing.renamed' })
    await passBy()
    await watch()
    await stop(true)
    for (let looks = 0; looks < 4; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    expect(kinds()).toEqual(['opened'])
  })

  it('is told of a step whose worker stands still, and holds the next ones', async () => {
    await late({ type: 'example.noop' }, { type: 'example.noop' })
    const [first] = await t.db
      .select()
      .from(outboxEvents)
      .orderBy(outboxEvents.id)
    const claimedSince = (claimedAt: Date) =>
      t.db
        .update(outboxEvents)
        .set({ status: 'processing', claimedAt, claimedBy: 'test:frozen' })
        .where(eq(outboxEvents.id, first.id))
    // One that was taken a moment ago is under way, however late it was
    await claimedSince(clock)
    await passBy()
    expect(await found()).toEqual([])
    // And is no sign that the older one is
    await claimedSince(new Date(+clock - 2 * HOUR))
    const other = await append(t.db, {
      aggregateType: 'thing',
      aggregateId: 'two',
      type: 'example.noop',
      key: 'under way',
    })
    await t.db
      .update(outboxEvents)
      .set({
        status: 'processing',
        claimedAt: clock,
        claimedBy: 'test:well',
      })
      .where(eq(outboxEvents.eventId, other.eventId))
    later(5 * MINUTE)
    expect(await found()).toEqual(['work_behind'])
  })

  it('is not told of a webhook whose worker stands still, nor of a paused type', async () => {
    await late({ type: 'integrations.deliver' })
    await t.db.update(outboxEvents).set({
      status: 'processing',
      claimedAt: new Date(+clock - 2 * HOUR),
      claimedBy: 'test:frozen',
    })
    await passBy()
    expect(await found()).toEqual([])
    await t.db.update(outboxEvents).set({ type: 'example.noop' })
    await setSwitch(t.db, {
      key: handlerPausedSwitch('example.noop'),
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    later(2 * HOUR)
    await passBy()
    expect(await found()).toEqual(['work_stopped'])
  })

  it('is over once the late step is paused, and does not say it was done', async () => {
    await late({ type: 'example.noop' })
    await passBy()
    await watch()
    await setSwitch(t.db, {
      key: handlerPausedSwitch('example.noop'),
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    for (let looks = 0; looks < 3; looks += 1) {
      later(5 * MINUTE)
      await watch()
    }
    // The pause gets an alert of its own when it goes on
    expect(kinds()).toEqual(['opened', 'closed'])
    expect(told[1].text).toContain('other than those that are paused')
  })

  it('is not told of what waits behind a dead step, which has an alert', async () => {
    await late(
      { type: 'example.noop', status: 'dead' },
      { type: 'example.noop' }
    )
    await passBy()
    expect(await found()).toEqual(['work_failed'])
  })

  it('is not told of a type that is paused, nor of webhooks to others', async () => {
    await late({ type: 'example.noop' })
    await setSwitch(t.db, {
      key: handlerPausedSwitch('example.noop'),
      value: true,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    // Past the hour that everything gets once a pause has begun
    later(2 * HOUR)
    await passBy()
    expect(await found()).toEqual(['work_stopped'])
    await t.db.update(outboxEvents).set({ type: 'integrations.deliver' })
    later(5 * MINUTE)
    expect(await found()).toEqual(['work_stopped'])
  })
})

describe.runIf(onPostgres)('the proof of the ledger', () => {
  /** The end of a scheduled run, with nobody outside to call. */
  const endOfRun = () =>
    endScheduledRun(t.db, { now: clock, isWatchWell: true })
  const provenAt = async () =>
    (await t.db.select().from(alertWatch))[0].ledgerProvenAt

  it('is made once a day, by a scheduled run', async () => {
    await watch()
    expect(await provenAt()).toBeNull()
    await endOfRun()
    const first = clock
    expect(await provenAt()).toEqual(first)
    later(HOUR)
    await endOfRun()
    expect(await provenAt()).toEqual(first)
    // A schedule of once a day can come an hour early
    later(22 * HOUR)
    await endOfRun()
    expect(await provenAt()).toEqual(clock)
    // What a run noted whose clock was ahead does not count
    clock = first
    await endOfRun()
    expect(await provenAt()).toEqual(first)
  })

  it('that does not come out is told, and made again on every run until it does', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 50_00n)
    const add = (cents: bigint) =>
      t.db
        .update(ledgerBalances)
        .set({ amount: sql`${ledgerBalances.amount} + ${cents}` })
        .where(eq(ledgerBalances.asset, 'USD'))
    await add(1n)
    await watch()
    await endOfRun()
    later(5 * MINUTE)
    await watch()
    expect(told[0].text).toMatch(/^Now: The ledger does not add up\./)

    await add(-1n)
    later(15 * MINUTE)
    await endOfRun()
    await watch()
    later(10 * MINUTE)
    await watch()
    expect(kinds()).toEqual(['opened', 'closed'])
  })

  it('that takes too long fails nothing, and is told after two days', async () => {
    await watch()
    // A read that waits for a lock takes as long as one of a huge table
    await withTx(t.db, async (tx) => {
      await tx.execute(sql`LOCK TABLE ledger_entries`)
      await proveLedger(t.db, clock, 200)
    })
    expect(await provenAt()).toBeNull()
    later(48 * HOUR)
    await watch()
    expect(await openAlerts()).toMatchObject([{ check: 'ledger_unproven' }])
  })
})

describe.skipIf(onPostgres)('a ledger in TigerBeetle', () => {
  it('is proven by the job that compares it, and by nothing else', async () => {
    await watch()
    await endScheduledRun(t.db, { now: clock, isWatchWell: true })
    later(48 * HOUR)
    await watch()
    expect(await openAlerts()).toMatchObject([
      { check: 'ledger_unproven', facts: { proof: 'comparison' } },
    ])

    await ledgerSweeper.run(t.db, { now: clock, budgetMs: 5_000 })
    later(5 * MINUTE)
    await watch()
    later(10 * MINUTE)
    await watch()
    expect(kinds()).toEqual(['opened', 'closed'])
  })
})
