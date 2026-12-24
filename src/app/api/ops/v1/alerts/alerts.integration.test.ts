import { eq, sql } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { ALERT_TIMINGS } from '~domain/alerts/timings'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { runWatch } from '~server/alerts'
import { withTx } from '~server/db/client'
import { alertMessages, alerts, auditLog } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { alertsProvider } from '~server/providers/alerts'
import { ProviderError } from '~server/providers/errors'
import { setSwitch } from '~server/system/switches'
import { createTestAuth, type TestAuth } from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { parkedTestDeposit } from '~test/setup/test-transfer'
import { callRoute, signedIn, type Caller } from '~test/support/route-caller'

import { POST as takeAlert } from './[alertId]/take/route'
import { GET as listAlerts } from './route'
import { GET as getAlertWatch } from './watch/route'

type Alert = components['schemas']['Alert']
type AlertWatch = components['schemas']['AlertWatch']

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const kick = vi.hoisted(() => vi.fn(() => false))
vi.mock('~server/work/kick', () => ({ kickBackgroundWork: kick }))

let t: TestDb
let testAuth: TestAuth
let riley: Caller
let morgan: Caller
let avery: Caller
let clock: Date
const later = (ms: number) => {
  clock = new Date(+clock + ms)
}

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  riley = await signedIn(t, testAuth, ['ops_reviewer'])
  morgan = await signedIn(t, testAuth, ['ops_admin'])
  avery = await signedIn(t, testAuth, ['auditor'])
})
afterAll(async () => {
  setRouteRuntime(undefined)
  alertsProvider.override(undefined)
  await t.close()
})
beforeEach(async () => {
  await t.db.execute(
    sql`TRUNCATE alert_messages, alerts, alert_watch, transfers, system_switches CASCADE`
  )
  clock = new Date()
  kick.mockClear()
  alertsProvider.override({ send: async () => {} })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    now: () => clock,
    alertTimings: { ...ALERT_TIMINGS, scheduleLateMs: 1000 * HOUR },
    heartbeatUrl: undefined,
  })
})

const look = () =>
  runWatch(t.db, { now: clock, workerId: 'test', budgetMs: 5_000 })
const stop = (value: boolean) =>
  setSwitch(t.db, {
    key: OUTBOX_PAUSED_SWITCH,
    value,
    actor: { type: 'operator', id: morgan.id },
  })

async function answer<Body>(response: Promise<Response>, status = 200) {
  const { status: got, json } = await response.then(async (it) => ({
    status: it.status,
    json: (await it.json()) as Body,
  }))
  expect(got, JSON.stringify(json)).toBe(status)
  return json
}
const listed = (who: Caller, query = '') =>
  answer<{ alerts: Alert[]; nextCursor: string | null }>(
    listAlerts(
      new Request(`http://localhost:3000/api/ops/v1/alerts${query}`, {
        headers: { cookie: who.cookie },
      }),
      { params: Promise.resolve({}) }
    )
  )
const take = (who: Caller, alert: Pick<Alert, 'id' | 'version'>) =>
  callRoute(takeAlert, who, {
    params: { alertId: alert.id },
    body: { expectedVersion: alert.version },
  })

/** The emergency stop on for more than half an hour, and told about. */
async function stoppedForLong(): Promise<Alert> {
  await stop(true)
  later(31 * MINUTE)
  await look()
  return (await listed(riley)).alerts[0]
}

describe('the list', () => {
  it('has the most urgent first, whatever is older', async () => {
    await parkedTestDeposit(t, { parkedAt: new Date(+clock - 2 * HOUR) })
    await look()
    const stopped = await stoppedForLong()
    const { alerts: all, nextCursor } = await listed(avery)
    expect(all.map(({ check }) => check)).toEqual([
      'work_stopped',
      'money_waiting',
    ])
    expect(nextCursor).toBeNull()
    expect(stopped).toMatchObject({
      severity: 'now',
      title: 'Background work is stopped',
      screen: '/ops/outbox',
      closedAt: null,
      taken: null,
      messages: [
        { kind: 'opened', sentAt: clock.toISOString(), lastError: null },
      ],
    })
  })

  it('has the last reminder only, and how many there were', async () => {
    await stoppedForLong()
    const openedAt = clock
    // Each comes after twice the time of the one before
    for (const minutes of [30, 30, 60]) {
      later(minutes * MINUTE)
      await look()
    }
    const [{ messages }] = (await listed(riley)).alerts
    expect(
      messages.map(({ kind, times, sentAt }) => ({ kind, times, sentAt }))
    ).toEqual([
      { kind: 'reminder', times: 3, sentAt: clock.toISOString() },
      {
        kind: 'opened',
        times: 1,
        sentAt: openedAt.toISOString(),
      },
    ])
    expect(messages[0].text).toMatch(/^Still open after 2 hours: /)
  })

  it('says the same to a member of staff whose own money it is about', async () => {
    const customer = await createTestCustomer(t, { userId: riley.id })
    await parkedTestDeposit(t, {
      customerId: customer.id,
      parkedAt: new Date(+clock - 2 * HOUR),
    })
    await look()
    const [own] = (await listed(riley)).alerts
    const [other] = (await listed(morgan)).alerts
    expect(own).toEqual(other)
    // Not how many, and not since when: one of either would name theirs
    expect(`${own.title} ${own.detail} ${own.todo}`).not.toMatch(/\d/)
  })

  it('has one that this version of the app does not know', async () => {
    // As after a rollback, or once a queue was taken out
    await t.db.insert(alerts).values({
      check: 'money_waiting',
      subject: 'refunds',
      facts: {},
      openedAt: clock,
      remindAt: clock,
    })
    expect((await listed(riley)).alerts).toMatchObject([
      {
        subject: 'refunds',
        severity: 'today',
        title: 'Something this version of the app does not watch',
      },
    ])
  })

  it('pages through the past ones, the newest first', async () => {
    for (let round = 0; round < 3; round += 1) {
      await stoppedForLong()
      await stop(false)
      later(5 * MINUTE)
      await look()
      later(10 * MINUTE)
      await look()
    }
    expect((await listed(riley)).alerts).toEqual([])
    const first = await listed(riley, '?view=past&limit=2')
    expect(first.alerts).toHaveLength(2)
    const rest = await listed(
      riley,
      `?view=past&limit=2&cursor=${first.nextCursor}`
    )
    expect(rest.nextCursor).toBeNull()
    const closed = [...first.alerts, ...rest.alerts].map((one) => one.closedAt!)
    expect(closed).toHaveLength(3)
    expect(closed).toEqual([...closed].sort().reverse())
    expect(first.alerts[0].messages.map(({ kind }) => kind)).toEqual([
      'closed',
      'opened',
    ])
    // Nothing is left to take
    expect(first.alerts[0].actions.take).toMatchObject({
      allowed: false,
      reason: 'ALERT_OVER',
    })
  })
})

describe('taking one', () => {
  it('shows who is on it, is in the audit log, and is said again less often', async () => {
    const alert = await stoppedForLong()
    expect(alert.actions.take).toEqual({ allowed: true })
    const taken = await answer<Alert>(take(riley, alert))
    expect(taken.taken).toMatchObject({
      by: { id: riley.id },
      at: clock.toISOString(),
    })
    expect(taken.actions.take).toMatchObject({ reason: 'ALERT_ALREADY_YOURS' })
    expect(taken.closedAt).toBeNull()

    const [row] = await t.db.select().from(alerts)
    expect(+row.remindAt).toBe(+clock + ALERT_TIMINGS.remindTakenMs.now.first)
    const [entry] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'alerts.alert.taken'))
    expect(entry).toMatchObject({
      actorId: riley.id,
      entityType: 'alert',
      entityId: alert.id,
      after: { takenBy: riley.id, check: 'work_stopped' },
    })
    // The other one sees it, and can take it over
    const [seen] = (await listed(morgan)).alerts
    expect(seen.taken?.by.id).toBe(riley.id)
    expect(seen.actions.take).toEqual({ allowed: true })
  })

  it('is one of two at the same moment, and the other learns who was first', async () => {
    const alert = await stoppedForLong()
    const answers = await Promise.all([take(riley, alert), take(morgan, alert)])
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409])
    const refused = answers.find(({ status }) => status === 409)!
    expect(((await refused.json()) as Problem).code).toBe('STALE_RECORD')
  })

  it('is no use once the problem is gone', async () => {
    const alert = await stoppedForLong()
    await stop(false)
    later(5 * MINUTE)
    await look()
    later(10 * MINUTE)
    await look()
    const [row] = await t.db.select().from(alerts)
    const problem = await answer<Problem>(take(riley, row), 409)
    expect(problem.code).toBe('ALERT_OVER')
    expect(alert.id).toBe(row.id)
  })

  it('is not for an auditor, nor for an alert there is not', async () => {
    const alert = await stoppedForLong()
    const [seen] = (await listed(avery)).alerts
    expect(seen.actions.take).toMatchObject({
      reason: 'ALERT_TAKE_NOT_PERMITTED',
    })
    await answer(take(avery, alert), 403)
    await answer(take(riley, { ...alert, id: crypto.randomUUID() }), 404)
    expect((await t.db.select().from(alerts))[0].takenBy).toBeNull()
  })

  it('waits for a look that is under way, and does not lose to it', async () => {
    const alert = await stoppedForLong()
    let done = () => {}
    const held = new Promise<void>((resolve) => (done = resolve))
    const looking = withTx(t.db, async (tx) => {
      await tx.select().from(alerts).for('update')
      await held
    })
    const taking = take(riley, alert)
    await new Promise((resolve) => setTimeout(resolve, 50))
    done()
    await looking
    await answer(taking)
  })
})

describe('the watch', () => {
  const watchOf = (who = riley) =>
    answer<AlertWatch>(callRoute(getAlertWatch, who))

  it('says what is watched and how it stands, and keeps itself going', async () => {
    const before = await watchOf()
    expect(before).toMatchObject({ checkedAt: null, watched: [] })
    expect(kick).toHaveBeenCalledTimes(1)

    await look()
    const { watched, ...rest } = await watchOf()
    // Just looked, so there is nothing to start
    expect(kick).toHaveBeenCalledTimes(1)
    expect(rest).toEqual({
      checkedAt: clock.toISOString(),
      channel: { adapter: 'mock', waitingSince: null, lastError: null },
      outside: { isSet: false, calledAt: null },
    })
    expect(watched).toHaveLength(12)
    // Nothing has come through a flow here, and no schedule has run
    const unknown = watched.filter(({ status }) => status === 'cannot_tell')
    expect(unknown).toHaveLength(8)
    expect(watched.every(({ status }) => status !== 'alert')).toBe(true)

    await stoppedForLong()
    const stopped = (await watchOf()).watched.find(
      ({ id }) => id === 'work_stopped'
    )
    expect(stopped).toMatchObject({ status: 'alert', now: 'See the alert.' })
  })

  it('says that nobody can be told, and since when', async () => {
    alertsProvider.override({
      send: async () => {
        throw new ProviderError({ code: 'HTTP_404', retryable: true })
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await stoppedForLong()
    expect((await watchOf()).channel).toEqual({
      adapter: 'mock',
      waitingSince: clock.toISOString(),
      lastError: 'HTTP_404',
    })
    vi.restoreAllMocks()
  })

  it('says nothing of a message that waits for its turn, for a while', async () => {
    await stoppedForLong()
    const writtenAt = clock.toISOString()
    await t.db.update(alertMessages).set({ sentAt: null })
    const waitingSince = async () => (await watchOf()).channel.waitingSince
    expect(await waitingSince()).toBeNull()
    later(15 * MINUTE)
    expect(await waitingSince()).toBe(writtenAt)
  })

  it('never has the address of the channel or of the watcher', async () => {
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: testAuth.adapter,
      now: () => clock,
      alertTimings: ALERT_TIMINGS,
      heartbeatUrl: 'https://watch.example.org/ping/secret-of-the-watcher',
    })
    await look()
    const body = await watchOf()
    expect(body.outside.isSet).toBe(true)
    expect(JSON.stringify(body)).not.toContain('watch.example.org')
  })
})
