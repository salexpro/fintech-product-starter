import { eq, sql } from 'drizzle-orm'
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

import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { outboxEvents, systemSwitches } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import {
  createHandlerRegistry,
  type OutboxHandler,
} from '~server/outbox/handlers'
import { setSwitch } from '~server/system/switches'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { kickBackgroundWork } from './kick'
import { OUTBOX_BUDGET_SHARE, runBackgroundWork } from './run'
import {
  sweepers as appSweepers,
  createSweeperRegistry,
  type SweepContext,
  type Sweeper,
} from './sweepers'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // Rows a test sweeper moves along, as a flow's own table would hold
  await t.db.execute(sql`
    CREATE TABLE test_jobs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      status text NOT NULL DEFAULT 'waiting',
      next_attempt_at timestamptz NOT NULL DEFAULT now()
    )
  `)
})

afterAll(() => t.close())

// Each test starts with an empty outbox, no jobs and the switches off
beforeEach(async () => {
  await t.db.execute(sql`TRUNCATE outbox_events, test_jobs`)
  await t.db.update(systemSwitches).set({ value: false })
})

afterEach(() => vi.restoreAllMocks())

const operator = { type: 'operator', id: 'op_morgan' } as const

const stop = (value: boolean) =>
  setSwitch(t.db, { key: OUTBOX_PAUSED_SWITCH, value, actor: operator })

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Appends `test.step` number `n`, each for an aggregate of its own. */
const step = (n: number, type = 'test.step') =>
  append(t.db, {
    aggregateType: 'thing',
    aggregateId: `thing_${n}`,
    type,
    key: String(n),
    payload: { n },
  })

const handlersFor = (handler: OutboxHandler = async () => {}) =>
  createHandlerRegistry().register('test.step', handler)

const statusOf = async (eventId: string) =>
  (
    await t.db
      .select({ status: outboxEvents.status })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, eventId))
  )[0].status

/** A sweeper that only says how many rows it handled, and records its context. */
function countingSweeper(
  name: string,
  handled: number,
  seen: SweepContext[] = []
): Sweeper {
  return {
    name,
    async run(_db, context) {
      seen.push(context)
      return { handled }
    },
  }
}

/**
 * A sweeper as a flow would write one: it claims due rows with FOR
 * UPDATE SKIP LOCKED, one transaction per row, and marks each done.
 */
const jobSweeper: Sweeper = {
  name: 'test.jobs',
  async run(db) {
    let handled = 0
    for (;;) {
      const moved = await db.transaction(async (tx) => {
        const due = await tx.execute<{ id: string }>(sql`
          SELECT id::text AS id FROM test_jobs
           WHERE status = 'waiting' AND next_attempt_at <= now()
           ORDER BY next_attempt_at, id
           LIMIT 1
             FOR UPDATE SKIP LOCKED
        `)
        if (due.rows.length === 0) return false
        // Long enough for an overlapping run to meet the lock
        await sleep(15)
        await tx.execute(
          sql`UPDATE test_jobs SET status = 'done' WHERE id = ${due.rows[0].id}::bigint`
        )
        return true
      })
      if (!moved) return { handled }
      handled += 1
    }
  },
}

const run = (
  overrides: Partial<Parameters<typeof runBackgroundWork>[1]> = {}
) =>
  runBackgroundWork(t.db, {
    budgetMs: 10_000,
    workerId: `test:${crypto.randomUUID()}`,
    handlers: handlersFor(),
    sweepers: createSweeperRegistry(),
    ...overrides,
  })

describe('createSweeperRegistry', () => {
  it('keeps sweepers in the order they were registered', () => {
    const registry = createSweeperRegistry()
      .register(countingSweeper('transfers.settle', 0))
      .register(countingSweeper('orders.fill', 0))
    expect(registry.all().map((sweeper) => sweeper.name)).toEqual([
      'transfers.settle',
      'orders.fill',
    ])
    expect(registry.get('orders.fill')?.name).toBe('orders.fill')
    expect(registry.get('nothing')).toBeUndefined()
  })

  it('refuses two sweepers under one name', () => {
    const registry = createSweeperRegistry().register(
      countingSweeper('transfers.settle', 0)
    )
    expect(() =>
      registry.register(countingSweeper('transfers.settle', 0))
    ).toThrow(/already registered/)
  })

  it.each(['', 'Transfers', 'transfers settle', 'transfers.', '.settle'])(
    'refuses the name %j',
    (name) => {
      expect(() =>
        createSweeperRegistry().register(countingSweeper(name, 0))
      ).toThrow(RangeError)
    }
  )
})

describe('runBackgroundWork', () => {
  it('drains the outbox, then runs each sweeper, and returns the counts', async () => {
    const order: string[] = []
    const first = await step(1)
    const second = await step(2)
    const sweepers = createSweeperRegistry()
      .register({
        name: 'transfers.settle',
        async run() {
          order.push('transfers.settle')
          return { handled: 3 }
        },
      })
      .register({
        name: 'orders.fill',
        async run() {
          order.push('orders.fill')
          return { handled: 0 }
        },
      })

    const result = await run({
      handlers: handlersFor(async (_tx, event) => {
        order.push(`event ${String(event.payload.n)}`)
      }),
      sweepers,
    })

    expect(order).toEqual([
      'event 1',
      'event 2',
      'transfers.settle',
      'orders.fill',
    ])
    expect(result).toMatchObject({
      stopped: false,
      outOfTime: false,
      outbox: { claimed: 2, done: 2, retried: 0, dead: 0, stopped: false },
      sweepers: [
        { name: 'transfers.settle', handled: 3, status: 'done' },
        { name: 'orders.fill', handled: 0, status: 'done' },
      ],
      handled: 3,
      failed: 0,
    })
    expect(await statusOf(first.eventId)).toBe('done')
    expect(await statusOf(second.eventId)).toBe('done')
  })

  it('uses the handlers and sweepers of the app unless it is given others', async () => {
    // `example.noop` is a handler the app registers, and does nothing
    const event = await step(1, 'example.noop')
    const result = await runBackgroundWork(t.db, {
      budgetMs: 10_000,
      workerId: 'test:defaults',
    })
    expect(result.outbox.done).toBe(1)
    // Every sweeper a flow registered ran, and found nothing due
    expect(result.sweepers).toEqual(
      appSweepers
        .all()
        .map(({ name }) => ({ name, handled: 0, stuck: 0, status: 'done' }))
    )
    expect(await statusOf(event.eventId)).toBe('done')
  })

  it('answers with nothing done when there is nothing to do', async () => {
    expect(await run()).toEqual({
      stopped: false,
      outOfTime: false,
      alerts: { status: 'done', opened: 0, closed: 0, sent: 0 },
      outbox: expect.objectContaining({ claimed: 0, done: 0 }),
      sweepers: [],
      handled: 0,
      stuck: 0,
      failed: 0,
    })
  })

  it('gives each sweeper the clock it was given', async () => {
    const seen: SweepContext[] = []
    const now = new Date('2026-03-01T10:00:00.000Z')
    await run({
      now: () => now,
      sweepers: createSweeperRegistry().register(
        countingSweeper('transfers.settle', 0, seen)
      ),
    })
    expect(seen[0].now).toEqual(now)
  })

  it('moves real rows along, and overlapping runs handle each row once', async () => {
    await t.db.execute(
      sql`INSERT INTO test_jobs (status) SELECT 'waiting' FROM generate_series(1, 12)`
    )
    // One that is not due yet stays where it is
    await t.db.execute(
      sql`INSERT INTO test_jobs (next_attempt_at) VALUES (now() + interval '1 hour')`
    )
    const sweepers = createSweeperRegistry().register(jobSweeper)

    const results = await Promise.all([
      run({ sweepers }),
      run({ sweepers }),
      run({ sweepers }),
    ])

    expect(results.reduce((sum, result) => sum + result.handled, 0)).toBe(12)
    const { rows } = await t.db.execute<{ status: string; n: number }>(
      sql`SELECT status, count(*)::int AS n FROM test_jobs GROUP BY status ORDER BY status`
    )
    expect(rows).toEqual([
      { status: 'done', n: 12 },
      { status: 'waiting', n: 1 },
    ])
  })
})

describe('the emergency stop', () => {
  it('stops the sweepers as well as the outbox', async () => {
    const event = await step(1)
    const seen: SweepContext[] = []
    await stop(true)

    const result = await run({
      sweepers: createSweeperRegistry()
        .register(countingSweeper('transfers.settle', 5, seen))
        .register(countingSweeper('orders.fill', 5, seen)),
    })

    expect(seen).toHaveLength(0)
    expect(result).toMatchObject({
      stopped: true,
      outbox: { stopped: true, claimed: 0, done: 0 },
      sweepers: [
        { name: 'transfers.settle', handled: 0, status: 'skipped' },
        { name: 'orders.fill', handled: 0, status: 'skipped' },
      ],
      handled: 0,
      failed: 0,
    })
    // Nothing is lost: the event waits for the switch to go off
    expect(await statusOf(event.eventId)).toBe('pending')

    await stop(false)
    const resumed = await run({
      sweepers: createSweeperRegistry().register(
        countingSweeper('transfers.settle', 5, seen)
      ),
    })
    expect(resumed).toMatchObject({ stopped: false, handled: 5 })
    expect(await statusOf(event.eventId)).toBe('done')
  })

  it('takes effect between two sweepers of a run already under way', async () => {
    const ran: string[] = []
    const result = await run({
      sweepers: createSweeperRegistry()
        .register({
          name: 'first.one',
          async run() {
            ran.push('first.one')
            // An operator pulls the stop while this one works
            await stop(true)
            return { handled: 1 }
          },
        })
        .register({
          name: 'second.one',
          async run() {
            ran.push('second.one')
            return { handled: 1 }
          },
        }),
    })

    expect(ran).toEqual(['first.one'])
    expect(result).toMatchObject({
      stopped: true,
      sweepers: [
        { name: 'first.one', handled: 1, status: 'done' },
        { name: 'second.one', handled: 0, status: 'skipped' },
      ],
      handled: 1,
    })
  })
})

describe('a sweeper that throws', () => {
  it('is logged and counted, and the others still run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await run({
      workerId: 'test:throwing',
      sweepers: createSweeperRegistry()
        .register(countingSweeper('before.it', 2))
        .register({
          name: 'broken.one',
          async run() {
            throw new Error('the provider table is missing')
          },
        })
        .register(countingSweeper('after.it', 4)),
    })

    expect(result).toMatchObject({
      stopped: false,
      sweepers: [
        { name: 'before.it', handled: 2, status: 'done' },
        { name: 'broken.one', handled: 0, status: 'failed' },
        { name: 'after.it', handled: 4, status: 'done' },
      ],
      handled: 6,
      failed: 1,
    })

    expect(error).toHaveBeenCalledOnce()
    const line = JSON.parse(String(error.mock.calls[0][0])) as Record<
      string,
      unknown
    >
    expect(line).toMatchObject({
      event: 'work.sweeper.failed',
      sweeper: 'broken.one',
      workerId: 'test:throwing',
      error: 'Error: the provider table is missing',
    })
    // Where it was thrown, without the message again
    expect(line.stack).toMatch(/^\s+at /)
  })

  it('logs a failed query of a sweeper by its cause, never its parameters', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const secret = `acct-4111-${crypto.randomUUID()}`
    await run({
      sweepers: createSweeperRegistry().register({
        name: 'leaky.one',
        async run(db) {
          await db.execute(sql`select ${secret}::int`)
          return { handled: 0 }
        },
      }),
    })

    const logged = error.mock.calls.map((call) => String(call[0])).join('\n')
    expect(logged).toContain('work.sweeper.failed')
    expect(logged).toContain('invalid input syntax for type integer')
    expect(logged).not.toContain(secret)
  })

  it('counts every one that failed, and logs something that is not an Error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await run({
      sweepers: createSweeperRegistry()
        .register({
          name: 'broken.one',
          async run() {
            throw new Error('first')
          },
        })
        .register({
          name: 'broken.two',
          run() {
            return Promise.reject('just a string')
          },
        }),
    })
    expect(result.failed).toBe(2)
    expect(error).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(error.mock.calls[1][0]))).toMatchObject({
      sweeper: 'broken.two',
      error: 'just a string',
    })
  })

  it('does not undo what the outbox did before it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const event = await step(1)
    const result = await run({
      sweepers: createSweeperRegistry().register({
        name: 'broken.one',
        async run() {
          throw new Error('no')
        },
      }),
    })
    expect(result.outbox.done).toBe(1)
    expect(await statusOf(event.eventId)).toBe('done')
  })
})

describe('the budget', () => {
  it('splits what is left evenly among the sweepers still to run', async () => {
    const seen: SweepContext[] = []
    const budgetMs = 9_000
    await run({
      budgetMs,
      sweepers: createSweeperRegistry()
        .register(countingSweeper('one.of', 0, seen))
        .register(countingSweeper('two.of', 0, seen))
        .register(countingSweeper('three.of', 0, seen)),
    })

    const [first, second, third] = seen.map((context) => context.budgetMs)
    // A third of what was left, then half, then all of it. Each run is
    // quick, so each next share is larger than the one before.
    expect(first).toBeGreaterThan(budgetMs / 3 - 1_000)
    expect(first).toBeLessThanOrEqual(budgetMs / 3)
    expect(second).toBeGreaterThan(first)
    expect(second).toBeLessThanOrEqual(budgetMs / 2)
    expect(third).toBeGreaterThan(second)
    expect(third).toBeLessThanOrEqual(budgetMs)
  })

  it('skips the sweepers there is no time left for, and says so', async () => {
    const result = await run({
      budgetMs: 300,
      sweepers: createSweeperRegistry()
        .register({
          name: 'slow.one',
          async run() {
            // Takes the whole budget and more
            await sleep(450)
            return { handled: 1 }
          },
        })
        .register(countingSweeper('late.one', 7)),
    })

    expect(result).toMatchObject({
      stopped: false,
      outOfTime: true,
      sweepers: [
        { name: 'slow.one', handled: 1, status: 'done' },
        { name: 'late.one', handled: 0, status: 'skipped' },
      ],
      handled: 1,
    })
  })

  it('runs nothing on a budget of zero, and leaves the events as they were', async () => {
    const event = await step(1)
    const seen: SweepContext[] = []
    const result = await run({
      budgetMs: 0,
      sweepers: createSweeperRegistry().register(
        countingSweeper('one.of', 1, seen)
      ),
    })
    expect(seen).toHaveLength(0)
    expect(result).toMatchObject({
      outOfTime: true,
      outbox: { claimed: 0, done: 0, outOfTime: true },
      sweepers: [{ name: 'one.of', status: 'skipped' }],
    })
    expect(await statusOf(event.eventId)).toBe('pending')
  })

  it('keeps time for the sweepers when the outbox has more than fits', async () => {
    for (let n = 1; n <= 6; n += 1) await step(n)
    const seen: SweepContext[] = []
    const budgetMs = 2_500
    const eventMs = budgetMs / 5

    const result = await run({
      budgetMs,
      batchSize: 10,
      // Each event takes a fifth of the budget, so the outbox's share
      // is used up after three of the six
      handlers: handlersFor(async () => {
        await sleep(eventMs)
      }),
      sweepers: createSweeperRegistry().register(
        countingSweeper('one.of', 1, seen)
      ),
    })

    // The outbox stopped at its share and gave back what it had not started
    expect(result.outbox.outOfTime).toBe(true)
    expect(result.outbox.done).toBeGreaterThanOrEqual(1)
    expect(result.outbox.done).toBeLessThan(6)
    expect(result.outbox.released).toBe(6 - result.outbox.done)
    // And the sweeper ran in what was left
    expect(seen).toHaveLength(1)
    expect(seen[0].budgetMs).toBeGreaterThan(0)
    expect(seen[0].budgetMs).toBeLessThanOrEqual(
      budgetMs * (1 - OUTBOX_BUDGET_SHARE)
    )
    expect(result).toMatchObject({ outOfTime: true, handled: 1 })
  })

  it('gives the outbox the whole budget when there are no sweepers', async () => {
    for (let n = 1; n <= 4; n += 1) await step(n)
    const budgetMs = 2_000
    const result = await run({
      budgetMs,
      // Four events of a fifth each. Under the share it has next to
      // sweepers, the outbox would stop after three.
      handlers: handlersFor(async () => {
        await sleep(budgetMs / 5)
      }),
    })
    expect(result.outbox.done).toBe(4)
    expect(result.sweepers).toEqual([])
  })
})

describe('kickBackgroundWork', () => {
  afterEach(() => setRouteRuntime(undefined))

  it('runs a short drain on the database of the app, after the response', async () => {
    setRouteRuntime({ databaseConfigured: true, db: t.db })
    const event = await step(1, 'example.noop')
    const scheduled: (() => Promise<void>)[] = []

    expect(
      kickBackgroundWork({ schedule: (task) => scheduled.push(task) })
    ).toBe(true)

    // Nothing has run yet: the response comes first
    expect(scheduled).toHaveLength(1)
    expect(await statusOf(event.eventId)).toBe('pending')

    await scheduled[0]()
    expect(await statusOf(event.eventId)).toBe('done')
  })

  it('is a no-op outside a request, where there is nothing to run after', async () => {
    setRouteRuntime({ databaseConfigured: true, db: t.db })
    const event = await step(1, 'example.noop')
    // No `schedule`: the real `after` of Next.js, called from a test
    expect(kickBackgroundWork()).toBe(false)
    await sleep(50)
    expect(await statusOf(event.eventId)).toBe('pending')
  })
})
