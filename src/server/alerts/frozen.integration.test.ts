import { sql } from 'drizzle-orm'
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

import { ALERT_TIMINGS } from '~domain/alerts/timings'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { getAuthAdapter } from '~server/auth'
import { withTx } from '~server/db/client'
import { alertMessages, alerts } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { alertsProvider } from '~server/providers/alerts'
import { setSwitch } from '~server/system/switches'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { runWatch } from '.'
import { takeAlert } from './ops'

/**
 * A run that stands still in the middle, as a function does that its platform
 * froze. Its connection lives on, and so would its locks.
 */

vi.mock('./limits', async (original) => {
  const limits = await original<typeof import('./limits')>()
  // As short as a test can wait for
  return { ...limits, limitTx: (tx: never) => limits.limitTx(tx, 5_000, 300) }
})

// With the ledger in TigerBeetle the first look waits for the connection to
// it, longer than that limit
vi.mock('~server/ledger/reachable', () => ({
  isLedgerReachable: async () => null,
}))

const MINUTE = 60_000

let t: TestDb
let clock: Date
beforeAll(async () => {
  t = await createTestDb()
})
afterAll(() => t.close())
beforeEach(async () => {
  clock = new Date()
  setRouteRuntime({
    db: t.db,
    now: () => clock,
    alertTimings: { ...ALERT_TIMINGS, scheduleLateMs: 1000 * 60 * MINUTE },
    heartbeatUrl: undefined,
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await setSwitch(t.db, {
    key: OUTBOX_PAUSED_SWITCH,
    value: true,
    actor: { type: 'operator', id: 'op_morgan' },
  })
  clock = new Date(+clock + 30 * MINUTE)
})
afterEach(async () => {
  alertsProvider.override(undefined)
  setRouteRuntime(undefined)
  vi.restoreAllMocks()
  await t.db.execute(
    sql`TRUNCATE alert_messages, alerts, alert_watch, system_switches CASCADE`
  )
})

const watch = () =>
  runWatch(t.db, { now: clock, workerId: 'test', budgetMs: 1_000 })

describe('a request that is frozen', () => {
  it('while it takes an alert lets go of it, and the app looks again', async () => {
    alertsProvider.override({ send: async () => {} })
    await watch()
    const [alert] = await t.db.select().from(alerts)
    let thaw = () => {}
    const ice = new Promise<void>((resolve) => (thaw = resolve))
    const frozen = withTx(t.db, async (tx) => {
      const { id: alertId, version: expectedVersion } = alert
      const viewer = { id: 'op_riley', permissions: [] }
      const auth = getAuthAdapter()
      // Whether they may take it does not matter: the alert is held by then
      await takeAlert(tx, {
        alertId,
        expectedVersion,
        viewer,
        auth,
        requestId: 'test',
        now: clock,
      }).catch(() => {})
      await ice
    }).catch(() => 'its connection was gone')

    clock = new Date(+clock + 5 * MINUTE)
    // It waits for the alert, and the limit ends the other
    expect(await watch()).toMatchObject({ status: 'done' })
    thaw()
    expect(await frozen).toBe('its connection was gone')
  })
})

describe('a run that is frozen', () => {
  it('while it sends does not keep the message from the next one', async () => {
    const sent: string[] = []
    let isFrozen = true
    let thaw = () => {}
    const ice = new Promise<void>((resolve) => (thaw = resolve))
    alertsProvider.override({
      async send({ kind }) {
        if (isFrozen) {
          isFrozen = false
          await ice
        }
        sent.push(kind)
      },
    })
    const frozen = watch()
    await vi.waitFor(() => expect(isFrozen).toBe(false), 5_000)
    // Its lock is there, so another run passes by
    expect(await watch()).toMatchObject({ status: 'done', sent: 0 })
    expect(sent).toEqual([])

    await vi.waitFor(
      async () => expect(await watch()).toMatchObject({ sent: 1 }),
      { timeout: 5_000, interval: 100 }
    )
    expect(sent).toEqual(['opened'])

    // Back again it finds its connection gone. The message went out twice
    thaw()
    expect(await frozen).toMatchObject({ status: 'failed' })
    const [message] = await t.db.select().from(alertMessages)
    expect(message.sentAt).toEqual(clock)
  })
})
