import { eq } from 'drizzle-orm'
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

import {
  DEMO_LIMIT_CODES,
  DEMO_SWITCH_LIFETIME_MS,
  DEMO_SWITCH_REFUSAL_COPY,
  DEMO_SWITCH_TURN_ON_EVERY_MS,
} from '~domain/demo/limits'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { rateLimitBuckets, systemSwitches } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { switchKeysOf } from '~server/outbox/ops-switches'
import { isSwitchOn } from '~server/system/switches'
import { runBackgroundWork } from '~server/work/run'
import { createSweeperRegistry } from '~server/work/sweepers'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { PUT as setOutboxSwitchRoute } from '../../app/api/ops/v1/switches/[key]/route'

// One visitor as an ops admin could keep the emergency stop on for
// good: turn it on again before its ten minutes are up, or once the
// demo had turned it off, or hold a type of event back with the stop
// and then with its own pause. In demo mode a switch that is on cannot
// be turned on again, and one switch, any of them, can be turned on
// once an hour, whoever asks, so nothing is held back more than ten
// minutes in any hour.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
vi.mock('~server/work/kick', () => ({ kickBackgroundWork: () => false }))

const PAUSED_TYPE = handlerPausedSwitch('example.noop')

let t: TestDb
let memory: MemoryAuth
let clock = new Date(Date.UTC(2026, 11, 3, 12, 0, 0))
const admins: string[] = []

beforeAll(async () => {
  t = await createTestDb()
  memory = createMemoryAuth()
  for (let i = 0; i < 2; i += 1) {
    const user = memory.addUser()
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles: ['ops_admin'], grantedBy: 'test' })
    )
    admins.push(user.id)
  }
})

afterAll(() => t.close())

beforeEach(async () => {
  demo.on = true
  clock = new Date(Date.UTC(2026, 11, 3, 12, 0, 0))
  await t.db.delete(systemSwitches)
  await t.db.delete(rateLimitBuckets)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    // The code is not what is tested here
    stepUpEnforcement: 'off',
    now: () => clock,
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  setRouteRuntime(undefined)
  vi.mocked(console.warn).mockRestore()
})

const versionOf = async (key: string) =>
  (
    await t.db
      .select({ version: systemSwitches.version })
      .from(systemSwitches)
      .where(eq(systemSwitches.key, key))
  )[0]?.version ?? 0

/** One admin, in a session of their own, sets a switch. */
async function set(
  admin: string,
  key: string,
  value: boolean,
  body: { note?: string; expectedVersion?: number } = {}
) {
  const { headers } = memory.signIn(admin)
  headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
  headers.set('content-type', 'application/json')
  const response = await setOutboxSwitchRoute(
    new Request(
      `http://localhost:3000/api/ops/v1/switches/${encodeURIComponent(key)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          value,
          note: value ? 'HANDLERS_DOING_HARM' : 'CAUSE_FIXED',
          expectedVersion: await versionOf(key),
          ...body,
        }),
      }
    ),
    { params: Promise.resolve({ key }) }
  )
  return {
    status: response.status,
    problem: response.ok ? null : ((await response.json()) as Problem),
    retryAfter: response.headers.get('retry-after'),
  }
}

/** The run of background work that turns old switches off. */
const run = () =>
  runBackgroundWork(t.db, {
    budgetMs: 5_000,
    workerId: `demo-switches-${crypto.randomUUID()}`,
    handlers: createHandlerRegistry(),
    sweepers: createSweeperRegistry(),
    now: () => clock,
  })

/**
 * Moves the clock on by `ms`, and the switch's own time of change to
 * when the clock stood at the turn-on: the database stamps it with the
 * time of the machine, not the test's clock.
 */
async function later(key: string, ms: number) {
  const turnedOnAt = clock
  clock = new Date(clock.getTime() + ms)
  await t.db
    .update(systemSwitches)
    .set({ updatedAt: turnedOnAt })
    .where(eq(systemSwitches.key, key))
}

describe('turning a switch on in demo mode', () => {
  it.each([OUTBOX_PAUSED_SWITCH, PAUSED_TYPE])(
    'refuses %s when it is on already, with its own code',
    async (key) => {
      expect((await set(admins[0], key, true)).status).toBe(200)
      const again = await set(admins[1], key, true)
      expect(again.status).toBe(409)
      expect(again.problem?.code).toBe(DEMO_LIMIT_CODES.switch_already_on)
      expect(again.problem?.detail).toBe(DEMO_SWITCH_REFUSAL_COPY.alreadyOn)
    }
  )

  it('lets a switch be turned on once an hour, whoever asks', async () => {
    expect((await set(admins[0], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
    expect((await set(admins[0], OUTBOX_PAUSED_SWITCH, false)).status).toBe(200)

    // Another visitor, in another session, a minute later
    clock = new Date(clock.getTime() + 60_000)
    const again = await set(admins[1], OUTBOX_PAUSED_SWITCH, true)
    expect(again.status).toBe(429)
    expect(again.problem?.code).toBe(DEMO_LIMIT_CODES.switch_once_an_hour)
    expect(again.problem?.detail).toBe(DEMO_SWITCH_REFUSAL_COPY.onceAnHour)
    expect(Number(again.retryAfter)).toBe(
      (DEMO_SWITCH_TURN_ON_EVERY_MS - 60_000) / 1000
    )
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(false)

    // One allowance for every switch: a type's pause cannot follow the
    // stop, or the two together would hold that type twice as long
    const pause = await set(admins[1], PAUSED_TYPE, true)
    expect(pause.status).toBe(429)
    expect(pause.problem?.code).toBe(DEMO_LIMIT_CODES.switch_once_an_hour)

    // An hour after it was turned on, it can be again
    clock = new Date(clock.getTime() + DEMO_SWITCH_TURN_ON_EVERY_MS)
    expect((await set(admins[1], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
  })

  it('keeps the stop on for no more than ten minutes in an hour', async () => {
    expect((await set(admins[0], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
    // Turned back off by the next run once its time is up
    await later(OUTBOX_PAUSED_SWITCH, DEMO_SWITCH_LIFETIME_MS)
    await run()
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(false)

    // Nobody can turn it on again for the rest of the hour
    for (const admin of admins) {
      expect((await set(admin, OUTBOX_PAUSED_SWITCH, true)).status).toBe(429)
    }
    clock = new Date(
      clock.getTime() + DEMO_SWITCH_TURN_ON_EVERY_MS - DEMO_SWITCH_LIFETIME_MS
    )
    expect((await set(admins[1], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
  })

  it('holds nothing back more than ten minutes in any hour, the stop and every type included', async () => {
    // Every switch the outbox screen offers: the stop and each type's
    // pause
    const keys = switchKeysOf()
    expect(keys).toContain(OUTBOX_PAUSED_SWITCH)
    expect(keys).toContain(PAUSED_TYPE)
    const pauses = keys.filter((key) => key !== OUTBOX_PAUSED_SWITCH)
    const start = clock

    // The stop first: no type's pause can follow it within the hour,
    // while it is on or after the demo turned it off
    expect((await set(admins[0], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
    clock = new Date(start.getTime() + 60_000)
    for (const key of pauses) {
      expect((await set(admins[1], key, true)).status, key).toBe(429)
    }
    // Ten minutes after it was turned on, the next run turns it off
    clock = start
    await later(OUTBOX_PAUSED_SWITCH, DEMO_SWITCH_LIFETIME_MS)
    await run()
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(false)
    clock = new Date(start.getTime() + DEMO_SWITCH_TURN_ON_EVERY_MS - 1_000)
    for (const key of keys) {
      expect((await set(admins[1], key, true)).status, key).toBe(429)
    }
    for (const key of keys) expect(await isSwitchOn(t.db, key), key).toBe(false)

    // A type's pause first, an hour later: the stop cannot follow it,
    // and neither can another type's pause
    clock = new Date(start.getTime() + DEMO_SWITCH_TURN_ON_EVERY_MS)
    expect((await set(admins[1], PAUSED_TYPE, true)).status).toBe(200)
    clock = new Date(clock.getTime() + 60_000)
    for (const key of keys.filter((key) => key !== PAUSED_TYPE)) {
      expect((await set(admins[0], key, true)).status, key).toBe(429)
    }
  })

  it('lets one of two switches turned on at the same moment through, and refuses the other', async () => {
    // Two visitors, each in a session of their own, each turning on a
    // different switch at once: the allowance is one for all of them,
    // so it is claimed once. Several rounds, so the two requests meet
    // at the claim in more than one order.
    for (let round = 0; round < 5; round += 1) {
      await t.db.delete(systemSwitches)
      await t.db.delete(rateLimitBuckets)
      const answers = await Promise.all([
        set(admins[0], OUTBOX_PAUSED_SWITCH, true),
        set(admins[1], PAUSED_TYPE, true),
      ])
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 429])
      const refused = answers.find((answer) => answer.status === 429)
      expect(refused?.problem?.code).toBe(DEMO_LIMIT_CODES.switch_once_an_hour)
      expect(Number(refused?.retryAfter)).toBe(
        DEMO_SWITCH_TURN_ON_EVERY_MS / 1000
      )
      const on = [
        await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH),
        await isSwitchOn(t.db, PAUSED_TYPE),
      ]
      expect(on.filter(Boolean), `round ${round}`).toHaveLength(1)
    }
  })

  it('claims no hour for a turn-on refused for another reason', async () => {
    // An old copy, and a note that does not fit turning it on
    const stale = await set(admins[0], OUTBOX_PAUSED_SWITCH, true, {
      expectedVersion: 41,
    })
    expect(stale.status).toBe(409)
    expect(stale.problem?.code).toBe('STALE_RECORD')
    const wrongNote = await set(admins[1], OUTBOX_PAUSED_SWITCH, true, {
      note: 'CAUSE_FIXED',
    })
    expect(wrongNote.status).toBe(422)
    // The hour is still there to take
    expect((await set(admins[1], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
  })

  it('still turns a switch off at any time', async () => {
    expect((await set(admins[0], PAUSED_TYPE, true)).status).toBe(200)
    expect((await set(admins[1], PAUSED_TYPE, false)).status).toBe(200)
    expect((await set(admins[1], PAUSED_TYPE, false)).status).toBe(200)
  })

  it('is as before with demo mode off: on twice in a row, and again at once', async () => {
    demo.on = false
    for (let i = 0; i < 2; i += 1) {
      expect((await set(admins[i], OUTBOX_PAUSED_SWITCH, true)).status).toBe(
        200
      )
    }
    expect((await set(admins[0], OUTBOX_PAUSED_SWITCH, false)).status).toBe(200)
    expect((await set(admins[1], OUTBOX_PAUSED_SWITCH, true)).status).toBe(200)
  })
})
