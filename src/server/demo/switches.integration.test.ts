import { and, eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DEMO_SWITCH_LIFETIME_MS } from '~domain/demo/limits'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { auditLog, systemSwitches } from '~server/db/schema'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { isSwitchOn, setSwitch } from '~server/system/switches'
import { runBackgroundWork } from '~server/work/run'
import { createSweeperRegistry } from '~server/work/sweepers'
import { createTestDb, type TestDb } from '~test/setup/test-db'

// In the demo a visitor as an ops admin can turn on the emergency stop,
// or pause a type of event, and leave. Then nothing would settle for
// anyone until the nightly reset. So in demo mode a switch turns itself
// back off after DEMO_SWITCH_LIFETIME_MS, on the next background run.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

let t: TestDb
const now = new Date(Date.UTC(2026, 11, 3, 12, 0, 0))
const pausedType = handlerPausedSwitch('test.step')

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

beforeEach(async () => {
  demo.on = true
  await t.db.delete(systemSwitches)
  // The audit log is append-only: remember what was there before
  earlier = new Set((await switchChanges()).map((row) => row.id))
})

let earlier = new Set<bigint>()

const switchChanges = () =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'system_switch'),
        eq(auditLog.actorType, 'system')
      )
    )

/** Turns a switch on, as a visitor as Morgan would, some time ago. */
async function turnedOn(key: string, ago: number) {
  await setSwitch(t.db, {
    key,
    value: true,
    actor: { type: 'operator', id: 'persona_morgan_diaz' },
    trigger: 'api',
    note: 'HANDLERS_DOING_HARM',
  })
  await t.db
    .update(systemSwitches)
    .set({ updatedAt: new Date(now.getTime() - ago) })
    .where(eq(systemSwitches.key, key))
}

const run = () =>
  runBackgroundWork(t.db, {
    budgetMs: 5_000,
    workerId: `demo-switches-${crypto.randomUUID()}`,
    handlers: createHandlerRegistry(),
    sweepers: createSweeperRegistry(),
    now: () => now,
  })

/** What the system changed in this test. */
const systemChanges = async () =>
  (await switchChanges()).filter((row) => !earlier.has(row.id))

describe('a switch in demo mode', () => {
  it('is about ten minutes', () => {
    expect(DEMO_SWITCH_LIFETIME_MS).toBe(10 * 60 * 1000)
  })

  it('turns itself off on the next run once its time is up, as the system, and says why', async () => {
    await turnedOn(OUTBOX_PAUSED_SWITCH, DEMO_SWITCH_LIFETIME_MS)
    await turnedOn(pausedType, DEMO_SWITCH_LIFETIME_MS + 60_000)

    const result = await run()

    expect(result.stopped).toBe(false)
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(false)
    expect(await isSwitchOn(t.db, pausedType)).toBe(false)
    const rows = await systemChanges()
    expect(rows.map((row) => row.entityId).sort()).toEqual(
      [OUTBOX_PAUSED_SWITCH, pausedType].sort()
    )
    for (const row of rows) {
      expect(row.action).toBe('system.switch.changed')
      expect(row.trigger).toBe('system')
      expect(row.after).toMatchObject({
        value: false,
        note: 'DEMO_TIME_LIMIT',
      })
    }
  })

  it('stays on until its time is up', async () => {
    await turnedOn(OUTBOX_PAUSED_SWITCH, DEMO_SWITCH_LIFETIME_MS - 60_000)
    const result = await run()
    expect(result.stopped).toBe(true)
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(true)
    expect(await systemChanges()).toEqual([])
  })

  it('stays on with demo mode off, however long ago it was turned on', async () => {
    demo.on = false
    await turnedOn(OUTBOX_PAUSED_SWITCH, 24 * 60 * 60 * 1000)
    const result = await run()
    expect(result.stopped).toBe(true)
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(true)
    expect(await systemChanges()).toEqual([])
  })
})
