import { asc, eq, inArray, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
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
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { hasEventTypeWords } from '~domain/outbox/words'
import { createDb, createPool, withTx, type Tx } from '~server/db/client'
import { auditLog, outboxEvents, systemSwitches } from '~server/db/schema'
import { isSwitchOn, setSwitch } from '~server/system/switches'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { append } from './append'
import {
  drain,
  lockAggregate,
  type DrainOptions,
  type DrainResult,
} from './drain'
import { eventIdFor, uuidV5 } from './event-id'
import {
  createHandlerRegistry,
  outboxHandlers,
  type OutboxEvent,
  type OutboxHandler,
} from './handlers'
import { requeueDead } from './requeue'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // What the test handler writes: one row each time it handles an event
  await t.db.execute(sql`
    CREATE TABLE handled (
      seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_id uuid NOT NULL,
      aggregate_id text NOT NULL,
      n integer NOT NULL,
      worker text NOT NULL
    )
  `)
})

afterAll(() => t.close())

// Each test starts with an empty outbox and the switches off
beforeEach(async () => {
  await t.db.execute(sql`TRUNCATE outbox_events, handled`)
  await t.db.update(systemSwitches).set({ value: false })
})

const operator = { type: 'operator', id: 'op_morgan' } as const

/** Appends `test.step` number `n` for an aggregate. */
const step = (aggregateId: string, n: number, type = 'test.step') =>
  append(t.db, {
    aggregateType: 'thing',
    aggregateId,
    type,
    key: String(n),
    payload: { n },
  })

/** A handler that records the event, in the handler's own transaction. */
const record =
  (worker: string): OutboxHandler =>
  async (tx, event) => {
    await tx.execute(sql`
      INSERT INTO handled (event_id, aggregate_id, n, worker)
      VALUES (${event.eventId}::uuid, ${event.aggregateId}, ${Number(event.payload.n)}, ${worker})
    `)
  }

const options = (
  worker: string,
  handler: OutboxHandler = record(worker),
  overrides: Partial<DrainOptions> = {}
): DrainOptions => ({
  budgetMs: 20_000,
  batchSize: 10,
  workerId: worker,
  handlers: createHandlerRegistry().register('test.step', handler),
  random: () => 0.999,
  ...overrides,
})

const handled = async () =>
  (
    await t.db.execute<{ event_id: string; aggregate_id: string; n: number }>(
      sql`SELECT event_id, aggregate_id, n FROM handled ORDER BY seq`
    )
  ).rows

const eventRow = async (eventId: string) => {
  const [row] = await t.db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.eventId, eventId))
  return row
}

/** Seconds from the database's clock until the event may run again. */
const secondsUntilNextAttempt = async (eventId: string) => {
  const { rows } = await t.db.execute<{ wait: number }>(sql`
    SELECT extract(epoch FROM next_attempt_at - now())::float8 AS wait
      FROM outbox_events WHERE event_id = ${eventId}::uuid
  `)
  return rows[0].wait
}

const makeDueNow = (eventId: string) =>
  t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(outboxEvents.eventId, eventId))

/**
 * A drain that only takes back stale claims. It has no handler for the
 * events the tests append, so it claims none of them, and with a stale
 * age of zero every claim that no running handler holds is stale to it.
 */
const sweeper = (worker: string): DrainOptions =>
  options(worker, record(worker), {
    handlers: createHandlerRegistry().register('test.unused', record(worker)),
    staleClaimMs: 0,
  })

/** Waits until a session of this database is queued for an advisory lock. */
const untilSomeoneWaitsForALock = async () => {
  for (let tries = 0; tries < 500; tries += 1) {
    const { rows } = await t.db.execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting
        FROM pg_locks l
        JOIN pg_database d ON d.oid = l.database
       WHERE l.locktype = 'advisory'
         AND NOT l.granted
         AND d.datname = current_database()
    `)
    if (rows[0].waiting > 0) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('No session is waiting for an advisory lock')
}

/** Sets how many runs an event has used, as if earlier ones had failed. */
const setAttempts = (eventId: string, attempts: number) =>
  t.db
    .update(outboxEvents)
    .set({ attempts })
    .where(eq(outboxEvents.eventId, eventId))

/** The audit rows about one event. */
const auditsOf = (eventId: string) =>
  t.db.select().from(auditLog).where(eq(auditLog.entityId, eventId))

/**
 * A pool of its own for a worker the test will stop. Errors on its
 * connections are expected once the test ends them, so they are ignored
 * instead of failing the run.
 */
const workerPool = (max: number) => {
  const pool = createPool(t.url, { max, connectionTimeoutMillis: 10_000 })
  pool.on('connect', (client) => client.on('error', () => {}))
  return { pool, db: createDb(pool) }
}

const backendPid = async (tx: Tx) => {
  const { rows } = await tx.execute<{ pid: number }>(
    sql`SELECT pg_backend_pid() AS pid`
  )
  return rows[0].pid
}

/**
 * Ends a worker's connection the way a platform that stops a function
 * does: the session goes away and its transaction rolls back. Waits
 * until the session has ended.
 */
const kill = async (pid: number) => {
  const { rows } = await t.pool.query<{ ended: boolean }>(
    'SELECT pg_terminate_backend($1, 5000) AS ended',
    [pid]
  )
  expect(rows[0].ended).toBe(true)
}

describe('append', () => {
  it('derives a stable version 5 id from aggregate, type and key', () => {
    const input = {
      aggregateType: 'transfer',
      aggregateId: 'trf_1',
      type: 'transfer.created',
      key: '1',
    }
    const id = eventIdFor(input)
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
    expect(eventIdFor({ ...input, payload: { other: true } })).toBe(id)
    expect(eventIdFor({ ...input, key: '2' })).not.toBe(id)
    expect(eventIdFor({ ...input, aggregateId: 'trf_2' })).not.toBe(id)
  })

  it('matches the published UUIDv5 test vector', () => {
    // RFC 9562, appendix A.4: the DNS namespace and "www.example.com"
    expect(
      uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')
    ).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2')
  })

  it('stores an event as pending, with its payload', async () => {
    const { eventId, appended } = await step('a', 1)
    expect(appended).toBe(true)
    expect(await eventRow(eventId)).toMatchObject({
      aggregateType: 'thing',
      aggregateId: 'a',
      type: 'test.step',
      payload: { n: 1 },
      status: 'pending',
      attempts: 0,
      claimedBy: null,
    })
  })

  it('drops a duplicate of the same event', async () => {
    const first = await step('a', 1)
    const second = await step('a', 1)
    const parallel = await Promise.all(
      Array.from({ length: 8 }, () => step('a', 1))
    )
    expect(second).toEqual({ eventId: first.eventId, appended: false })
    expect(parallel.every((result) => !result.appended)).toBe(true)
    expect(await t.db.select().from(outboxEvents)).toHaveLength(1)
  })

  it('commits or rolls back with the change it describes', async () => {
    await expect(
      withTx(t.db, async (tx) => {
        await append(tx, {
          aggregateType: 'thing',
          aggregateId: 'a',
          type: 'test.step',
          key: '1',
        })
        throw new Error('the change failed')
      })
    ).rejects.toThrow('the change failed')
    expect(await t.db.select().from(outboxEvents)).toHaveLength(0)
  })

  it('keeps secrets out of the payload and bigints as strings', async () => {
    const { eventId } = await append(t.db, {
      aggregateType: 'thing',
      aggregateId: 'a',
      type: 'test.step',
      key: 'secret',
      payload: { amount: 12_500n, apiKey: 'sk_live_abc' },
    })
    expect((await eventRow(eventId)).payload).toEqual({
      amount: '12500',
      apiKey: '[redacted]',
    })
  })

  it('stores a payload that carries a NUL character, in the transaction of its change', async () => {
    const { eventId } = await withTx(t.db, async (tx) => {
      const appended = await append(tx, {
        aggregateType: 'thing',
        aggregateId: 'nul',
        type: 'test.step',
        key: 'nul',
        payload: { message: 'bad\u0000input', 'odd\u0000key': 'x' },
      })
      // The change the event describes can still commit
      await tx.execute(sql`select 1`)
      return appended
    })
    expect((await eventRow(eventId)).payload).toEqual({
      message: 'bad\uFFFDinput',
      'odd\uFFFDkey': 'x',
    })
  })

  it('refuses an event it could not route or identify', async () => {
    const base = { aggregateType: 'thing', aggregateId: 'a', key: '1' }
    await expect(append(t.db, { ...base, type: 'Step' })).rejects.toThrow(
      RangeError
    )
    await expect(
      append(t.db, { ...base, type: 'test.step', key: '' })
    ).rejects.toThrow(RangeError)
  })
})

describe('drain', () => {
  it('handles pending events and marks them done', async () => {
    const { eventId } = await step('a', 1)
    const result = await drain(t.db, options('w1'))

    expect(result).toMatchObject({ claimed: 1, done: 1, retried: 0, dead: 0 })
    expect(await handled()).toEqual([
      { event_id: eventId, aggregate_id: 'a', n: 1 },
    ])
    const row = await eventRow(eventId)
    expect(row).toMatchObject({
      status: 'done',
      attempts: 1,
      claimedBy: null,
      claimedAt: null,
    })
    expect(row.processedAt).toBeInstanceOf(Date)
  })

  it('handles each event exactly once with four drainers at once', async () => {
    // 240 events over 24 aggregates, interleaved
    const aggregates = Array.from({ length: 24 }, (_, index) => `agg_${index}`)
    for (let n = 1; n <= 10; n += 1) {
      for (const aggregate of aggregates) await step(aggregate, n)
    }

    const workers = ['w1', 'w2', 'w3', 'w4']
    const results = await Promise.all(
      workers.map((worker) =>
        // Small batches, so the workers keep crossing each other
        drain(t.db, options(worker, record(worker), { batchSize: 3 }))
      )
    )

    const rows = await handled()
    expect(rows).toHaveLength(240)
    expect(new Set(rows.map((row) => row.event_id)).size).toBe(240)
    expect(results.reduce((sum, result) => sum + result.done, 0)).toBe(240)
    expect(results.every((result) => result.dead + result.retried === 0)).toBe(
      true
    )
    const statuses = await t.db
      .select({ status: outboxEvents.status, attempts: outboxEvents.attempts })
      .from(outboxEvents)
    expect(
      statuses.every((row) => row.status === 'done' && row.attempts === 1)
    ).toBe(true)

    // More than one worker did real work
    const { rows: byWorker } = await t.db.execute<{ worker: string }>(
      sql`SELECT DISTINCT worker FROM handled`
    )
    expect(byWorker.length).toBeGreaterThan(1)

    // And every aggregate saw its events in the order they were appended
    for (const aggregate of aggregates) {
      const order = rows
        .filter((row) => row.aggregate_id === aggregate)
        .map((row) => row.n)
      expect(order).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    }
  })

  it('rolls back what a handler wrote when it throws', async () => {
    await step('a', 1)
    const result = await drain(
      t.db,
      options('w1', async (tx, event) => {
        await record('w1')(tx, event)
        throw new Error('provider is down')
      })
    )
    expect(result).toMatchObject({ claimed: 1, done: 0, retried: 1 })
    expect(await handled()).toEqual([])
  })

  it('retries a failing event with a growing wait, then marks it dead', async () => {
    const { eventId } = await step('a', 1)
    const failing = options(
      'w1',
      async () => {
        throw new TypeError('provider is down')
      },
      {
        maxAttempts: 5,
        backoff: { baseMs: 10_000, factor: 2, capMs: 60_000 },
        random: () => 0.999,
      }
    )

    const waits: number[] = []
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await drain(t.db, failing)
      expect(result).toMatchObject({ claimed: 1, retried: 1, dead: 0 })
      expect(await eventRow(eventId)).toMatchObject({
        status: 'pending',
        attempts: attempt,
        lastError: 'TypeError: provider is down',
        claimedBy: null,
      })
      waits.push(await secondsUntilNextAttempt(eventId))

      // Not due yet: another drain leaves it alone
      expect((await drain(t.db, failing)).claimed).toBe(0)
      await makeDueNow(eventId)
    }

    // 10 s, 20 s, 40 s, then the 60 s cap, each just under its ceiling
    const expected = [10, 20, 40, 60]
    waits.forEach((wait, index) => {
      expect(wait).toBeGreaterThan(expected[index] - 2)
      expect(wait).toBeLessThanOrEqual(expected[index])
    })
    expect(
      waits[0] < waits[1] && waits[1] < waits[2] && waits[2] < waits[3]
    ).toBe(true)

    // The fifth failure is the last
    const last = await drain(t.db, failing)
    expect(last).toMatchObject({ claimed: 1, retried: 0, dead: 1 })
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      attempts: 5,
      lastError: 'TypeError: provider is down',
    })
    await makeDueNow(eventId)
    expect((await drain(t.db, failing)).claimed).toBe(0)

    const audit = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, eventId))
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'outbox.event.dead',
      actorType: 'system',
      severity: 'high',
      after: { type: 'test.step', aggregateId: 'a', attempts: 5 },
    })
  })

  it('counts the wait from the failure, not from the start of the run', async () => {
    const { eventId } = await step('slow-then-fails', 1)
    // The run takes longer than the wait that follows it
    const slow = options(
      'w1',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_200))
        throw new TypeError('provider is down')
      },
      { backoff: { baseMs: 1_000, factor: 2, capMs: 60_000 } }
    )

    expect(await drain(t.db, slow)).toMatchObject({ claimed: 1, retried: 1 })

    // Just under a second is left. Counted from the start of the run,
    // the wait would be over already.
    expect(await secondsUntilNextAttempt(eventId)).toBeGreaterThan(0.5)
    expect((await drain(t.db, slow)).claimed).toBe(0)
  })

  it('holds later events of an aggregate behind one that is retrying or dead', async () => {
    const first = await step('held', 1)
    await step('held', 2)
    await step('free', 1)
    let healthy = false
    const flaky = options(
      'w1',
      async (tx, event) => {
        if (event.aggregateId === 'held' && event.payload.n === 1 && !healthy) {
          throw new Error('not yet')
        }
        await record('w1')(tx, event)
      },
      { maxAttempts: 2 }
    )

    // Attempt 1 fails: held/2 waits behind it, free/1 goes through
    await drain(t.db, flaky)
    expect(
      (await handled()).map((row) => `${row.aggregate_id}/${row.n}`)
    ).toEqual(['free/1'])

    // Attempt 2 fails and held/1 is dead: held/2 still waits
    await makeDueNow(first.eventId)
    expect(await drain(t.db, flaky)).toMatchObject({ dead: 1 })
    expect((await drain(t.db, flaky)).claimed).toBe(0)
    expect(await handled()).toHaveLength(1)

    // An operator requeues it once the cause is fixed
    healthy = true
    expect(
      await requeueDead(t.db, { eventId: first.eventId, actor: operator })
    ).toBe(true)
    expect(
      await requeueDead(t.db, { eventId: first.eventId, actor: operator })
    ).toBe(false)
    await drain(t.db, flaky)

    expect(
      (await handled()).map((row) => `${row.aggregate_id}/${row.n}`)
    ).toEqual(['free/1', 'held/1', 'held/2'])
    const audit = await t.db
      .select({ action: auditLog.action, actorId: auditLog.actorId })
      .from(auditLog)
      .where(eq(auditLog.entityId, first.eventId))
      .orderBy(asc(auditLog.id))
    expect(audit).toEqual([
      { action: 'outbox.event.dead', actorId: null },
      { action: 'outbox.event.requeued', actorId: 'op_morgan' },
    ])
  })

  it('reclaims a claim whose worker has gone, and leaves a fresh one', async () => {
    const stale = await step('a', 1)
    const fresh = await step('b', 1)
    const crash = (eventId: string, age: string) =>
      t.db
        .update(outboxEvents)
        .set({
          status: 'processing',
          claimedBy: 'w-crashed',
          claimedAt: sql`now() - ${age}::interval`,
          attempts: 1,
        })
        .where(eq(outboxEvents.eventId, eventId))
    await crash(stale.eventId, '3 minutes')
    await crash(fresh.eventId, '90 seconds')

    const result = await drain(t.db, options('w2'))

    expect(result).toMatchObject({ reclaimed: 1, claimed: 1, done: 1 })
    expect(await eventRow(stale.eventId)).toMatchObject({
      status: 'done',
      attempts: 2,
    })
    expect(await eventRow(fresh.eventId)).toMatchObject({
      status: 'processing',
      claimedBy: 'w-crashed',
      attempts: 1,
    })
    expect((await handled()).map((row) => row.aggregate_id)).toEqual(['a'])
  })

  it('does not reclaim an old claim whose handler is still running', async () => {
    const { eventId } = await step('a', 1)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    // w1 takes the event and its handler hangs
    const slow = drain(
      t.db,
      options('w1', async (tx, event) => {
        started()
        await gate
        await record('w1')(tx, event)
      })
    )
    await running

    // With a stale age of zero every claim counts as abandoned, but w1
    // holds the row lock, which shows it is alive
    const other = await drain(
      t.db,
      options('w2', record('w2'), { staleClaimMs: 0 })
    )
    expect(other).toMatchObject({ reclaimed: 0, claimed: 0 })

    release()
    expect(await slow).toMatchObject({ done: 1 })
    expect(await handled()).toHaveLength(1)
    expect(await eventRow(eventId)).toMatchObject({
      status: 'done',
      attempts: 1,
    })
  })

  it('keeps the error of a slow handler that fails while others sweep', async () => {
    const event = await step('slow-fail', 1)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    const slow = drain(
      t.db,
      options('w1', async () => {
        started()
        await gate
        throw new Error('The provider said no')
      })
    )
    await running

    // Other drains sweep without pause, and every claim is stale to them.
    // Nothing may take the event between the error and its record.
    let sweeping = true
    const sweeps = (async () => {
      let reclaimed = 0
      while (sweeping) reclaimed += (await drain(t.db, sweeper('w2'))).reclaimed
      return reclaimed
    })()

    release()
    expect(await slow).toMatchObject({ retried: 1, lost: 0, dead: 0 })
    sweeping = false
    expect(await sweeps).toBe(0)

    expect(await eventRow(event.eventId)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: expect.stringContaining('The provider said no'),
      claimedBy: null,
      startedAt: null,
    })
    expect(await secondsUntilNextAttempt(event.eventId)).toBeGreaterThan(0)
  })

  it('does not reclaim a claim whose worker is waiting for the aggregate lock', async () => {
    const { eventId } = await step('a', 1)
    let unlock!: () => void
    const held = new Promise<void>((resolve) => (unlock = resolve))
    let locked!: () => void
    const holding = new Promise<void>((resolve) => (locked = resolve))

    // A request that changes the aggregate holds its lock for a while
    const request = withTx(t.db, async (tx) => {
      await lockAggregate(tx, 'thing', 'a')
      locked()
      await held
    })
    await holding

    // w1 takes the event and waits for the aggregate
    const waiting = drain(t.db, options('w1'))
    await untilSomeoneWaitsForALock()

    // w1 holds the row lock while it waits, which shows it is alive
    expect(await drain(t.db, sweeper('w2'))).toMatchObject({ reclaimed: 0 })

    unlock()
    await request
    expect(await waiting).toMatchObject({ done: 1, lost: 0 })
    expect(await eventRow(eventId)).toMatchObject({
      status: 'done',
      attempts: 1,
    })
  })

  it('does not cost a waiting batch-mate an attempt while its worker is slow', async () => {
    await step('slow', 1)
    const mate = await step('mate', 1)
    await setAttempts(mate.eventId, 7)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    // w1 claims both and its first handler hangs. The other event waits
    // for its turn, and nothing holds its row
    const slow = drain(
      t.db,
      options(
        'w1',
        async (tx, event) => {
          if (event.aggregateId === 'slow') {
            started()
            await gate
          }
          await record('w1')(tx, event)
        },
        { batchSize: 2 }
      )
    )
    await running

    // Every claim is stale to w2. The running handler holds its row. The
    // waiting event never started, so it comes back with its last
    // attempt unused, and w2 runs it
    const other = await drain(
      t.db,
      options('w2', record('w2'), { staleClaimMs: 0 })
    )
    expect(other).toMatchObject({ reclaimed: 1, claimed: 1, done: 1 })
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'done',
      attempts: 8,
    })
    expect(await auditsOf(mate.eventId)).toEqual([])

    // w1 finishes its handler, then finds the other event taken over
    release()
    expect(await slow).toMatchObject({ claimed: 2, done: 1, lost: 1 })
    expect((await handled()).map((row) => row.aggregate_id)).toEqual([
      'mate',
      'slow',
    ])
  })

  it('does not cost a batch-mate an attempt when a slow handler outlasts the budget', async () => {
    await step('overrun', 1)
    const mate = await step('left', 1)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    const slow = drain(
      t.db,
      options(
        'w1',
        async (tx, event) => {
          if (event.aggregateId === 'overrun') {
            started()
            await gate
          }
          await record('w1')(tx, event)
        },
        { batchSize: 2, budgetMs: 300 }
      )
    )
    await running

    // w2 takes over the event that w1 has not started
    expect(
      await drain(t.db, options('w2', record('w2'), { staleClaimMs: 0 }))
    ).toMatchObject({ reclaimed: 1, done: 1 })

    // w1's budget runs out while its handler hangs. When the handler
    // returns there is nothing left to give back
    await new Promise((resolve) => setTimeout(resolve, 400))
    release()
    expect(await slow).toMatchObject({
      claimed: 2,
      done: 1,
      released: 0,
      lost: 1,
      outOfTime: true,
    })
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'done',
      attempts: 1,
    })
  })

  it('gives back the untouched claims of a worker stopped between events', async () => {
    await step('first', 1)
    const mate = await step('second', 1)
    await setAttempts(mate.eventId, 7)

    // w1 has one connection, and the test takes it as soon as w1 is done
    // with the first event. So w1 stops before it starts the second, as
    // an invocation frozen or killed there would
    const w1 = workerPool(1)
    let stopped!: (client: PoolClient) => void
    const between = new Promise<PoolClient>((resolve) => (stopped = resolve))
    const frozen = drain(
      w1.db,
      options(
        'w1',
        async (tx, event) => {
          await record('w1')(tx, event)
          if (event.aggregateId === 'first')
            void w1.pool.connect().then(stopped)
        },
        { batchSize: 2 }
      )
    )
    const held = await between

    // The second event never started, so it comes back with its last
    // attempt unused
    expect(
      await drain(t.db, options('w2', record('w2'), { staleClaimMs: 0 }))
    ).toMatchObject({ reclaimed: 1, claimed: 1, done: 1 })
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'done',
      attempts: 8,
    })
    expect(await auditsOf(mate.eventId)).toEqual([])

    // If w1 comes back, the second event is no longer its own
    held.release()
    expect(await frozen).toMatchObject({ claimed: 2, done: 1, lost: 1 })
    expect((await handled()).map((row) => row.aggregate_id)).toEqual([
      'first',
      'second',
    ])
    await w1.pool.end()
  })

  it('counts the run of a worker killed mid-handler, and not its batch-mate', async () => {
    const crashed = await step('crash', 1)
    const mate = await step('behind', 1)
    const w1 = workerPool(2)
    let wake!: () => void
    const gate = new Promise<void>((resolve) => (wake = resolve))
    let started!: (pid: number) => void
    const running = new Promise<number>((resolve) => (started = resolve))

    const doomed = drain(
      w1.db,
      options(
        'w1',
        async (tx, event) => {
          if (event.aggregateId === 'crash') {
            started(await backendPid(tx))
            await gate
          }
          await record('w1')(tx, event)
        },
        { batchSize: 2 }
      )
    )

    // The platform stops w1 in the middle of the handler: its connection
    // drops and the handler's transaction rolls back
    await kill(await running)

    expect(await drain(t.db, sweeper('w2'))).toMatchObject({
      reclaimed: 2,
      claimed: 0,
    })
    // The run that started counts. The event behind it never started
    expect(await eventRow(crashed.eventId)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'The worker w1 stopped responding',
    })
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: null,
    })

    expect(await drain(t.db, options('w3'))).toMatchObject({ done: 2 })
    expect(await eventRow(crashed.eventId)).toMatchObject({ attempts: 2 })
    expect(await eventRow(mate.eventId)).toMatchObject({ attempts: 1 })

    // Had w1 only been frozen, it wakes up to find both events gone
    wake()
    expect(await doomed).toMatchObject({ claimed: 2, done: 0, lost: 2 })
    expect((await handled()).map((row) => row.aggregate_id)).toEqual([
      'crash',
      'behind',
    ])
    await w1.pool.end()
  })

  it('gives a handler registered with attempts of its own that many, whatever the default', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { eventId } = await step('a', 1)
    const quick = createHandlerRegistry().register(
      'test.step',
      async () => {
        throw new TypeError('provider is down')
      },
      { maxAttempts: 2 }
    )
    // The run's own setting is the default for types that set none
    const run = () =>
      drain(t.db, { ...options('w1'), handlers: quick, maxAttempts: 30 })

    expect(await run()).toMatchObject({ retried: 1, dead: 0 })
    await makeDueNow(eventId)
    expect(await run()).toMatchObject({ retried: 0, dead: 1 })
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      attempts: 2,
    })
    vi.restoreAllMocks()
  })

  it('marks a reclaimed event dead after the attempts of its own handler', async () => {
    const { eventId } = await step('a', 1)
    await t.db
      .update(outboxEvents)
      .set({
        status: 'processing',
        claimedBy: 'w-crashed',
        claimedAt: sql`now() - interval '10 minutes'`,
        startedAt: sql`now() - interval '10 minutes'`,
        attempts: 2,
      })
      .where(eq(outboxEvents.eventId, eventId))

    const handlers = createHandlerRegistry().register(
      'test.step',
      record('w2'),
      { maxAttempts: 2 }
    )
    expect(
      await drain(t.db, { ...options('w2'), handlers, maxAttempts: 30 })
    ).toMatchObject({ reclaimed: 1 })
    expect(await eventRow(eventId)).toMatchObject({ status: 'dead' })
  })

  it('refuses a handler with attempts it cannot use', () => {
    for (const maxAttempts of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        createHandlerRegistry().register('test.step', record('w'), {
          maxAttempts,
        })
      ).toThrow(RangeError)
    }
  })

  it('marks a reclaimed event dead when its attempts are used up', async () => {
    const { eventId } = await step('a', 1)
    // w-crashed died while its handler ran
    await t.db
      .update(outboxEvents)
      .set({
        status: 'processing',
        claimedBy: 'w-crashed',
        claimedAt: sql`now() - interval '10 minutes'`,
        startedAt: sql`now() - interval '10 minutes'`,
        attempts: 3,
      })
      .where(eq(outboxEvents.eventId, eventId))

    const result = await drain(
      t.db,
      options('w2', record('w2'), { maxAttempts: 3 })
    )

    expect(result).toMatchObject({ reclaimed: 1, claimed: 0 })
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      lastError: 'The worker w-crashed stopped responding',
    })
    expect(await handled()).toEqual([])
  })

  it('marks an event that kills every worker dead, and not the event behind it', async () => {
    const poison = await step('poison', 1)
    const mate = await step('bystander', 1)
    const workers = workerPool(12)
    const wake: Array<() => void> = []
    const frozen: Array<Promise<DrainResult>> = []

    // Each worker takes back what the one before it left, claims both
    // events again and is killed in the handler of the first. Fewer
    // attempts than the default, so the workers fit in their pool.
    const allowed = 6
    for (let attempt = 1; attempt <= allowed; attempt += 1) {
      const worker = `w${attempt}`
      let started!: (pid: number) => void
      const running = new Promise<number>((resolve) => (started = resolve))
      const gate = new Promise<void>((resolve) => wake.push(resolve))
      frozen.push(
        drain(
          workers.db,
          options(
            worker,
            async (tx, event) => {
              if (event.aggregateId === 'poison') {
                started(await backendPid(tx))
                await gate
              }
              await record(worker)(tx, event)
            },
            { batchSize: 2, staleClaimMs: 0, maxAttempts: allowed }
          )
        )
      )
      await kill(await running)
      expect(await eventRow(poison.eventId)).toMatchObject({
        attempts: attempt,
      })
    }

    // The last run used the last attempt
    expect(
      await drain(t.db, { ...sweeper('w-sweep'), maxAttempts: allowed })
    ).toMatchObject({
      reclaimed: 2,
    })
    expect(await eventRow(poison.eventId)).toMatchObject({
      status: 'dead',
      attempts: allowed,
      lastError: `The worker w${allowed} stopped responding`,
    })
    const audit = await auditsOf(poison.eventId)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'outbox.event.dead',
      severity: 'high',
    })

    // The event behind it never started, so it has every attempt left
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'pending',
      attempts: 0,
    })
    expect(await auditsOf(mate.eventId)).toEqual([])
    expect(await drain(t.db, options('w-next'))).toMatchObject({ done: 1 })
    expect(await eventRow(mate.eventId)).toMatchObject({
      status: 'done',
      attempts: 1,
    })

    // Workers that were only frozen wake up and find nothing of theirs
    for (const resolve of wake) resolve()
    const results = await Promise.all(frozen)
    expect(
      results.every((result) => result.done === 0 && result.lost === 2)
    ).toBe(true)
    expect((await handled()).map((row) => row.aggregate_id)).toEqual([
      'bystander',
    ])
    await workers.pool.end()
  })

  it('applies an event once when a slow worker and its replacement both have it', async () => {
    const { eventId } = await step('a', 1)
    // w1 claimed it, then stalled before it began handling
    const [claimed] = await t.db
      .update(outboxEvents)
      .set({
        status: 'processing',
        claimedBy: 'w1',
        claimedAt: sql`now() - interval '5 minutes'`,
        attempts: 1,
      })
      .where(eq(outboxEvents.eventId, eventId))
      .returning()

    // w2 reclaims and handles it
    expect(await drain(t.db, options('w2'))).toMatchObject({
      reclaimed: 1,
      done: 1,
    })

    // w1 wakes up and tries to finish under its old claim
    const late = await withTx(t.db, async (tx) => {
      await lockAggregate(tx, claimed.aggregateType, claimed.aggregateId)
      const [mine] = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(
          sql`${outboxEvents.id} = ${claimed.id} AND ${outboxEvents.status} = 'processing'
              AND ${outboxEvents.claimedBy} = 'w1' AND ${outboxEvents.attempts} = ${claimed.attempts}`
        )
        .for('update')
      return mine ? 'still mine' : 'lost'
    })

    expect(late).toBe('lost')
    expect(await handled()).toHaveLength(1)
  })

  it('stops when the emergency stop is on, and resumes when it is off', async () => {
    await step('a', 1)
    await step('b', 1)
    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: true,
      actor: operator,
    })

    const paused = await drain(t.db, options('w1'))
    expect(paused).toMatchObject({ stopped: true, claimed: 0, done: 0 })
    expect(await handled()).toEqual([])
    const rows = await t.db.select().from(outboxEvents)
    expect(
      rows.every((row) => row.status === 'pending' && row.attempts === 0)
    ).toBe(true)

    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: false,
      actor: operator,
    })
    const resumed = await drain(t.db, options('w1'))
    expect(resumed).toMatchObject({ stopped: false, done: 2 })
  })

  it('stops a drain that is already running, between batches', async () => {
    for (let n = 1; n <= 6; n += 1) await step(`agg_${n}`, 1)
    let seen = 0
    const result = await drain(
      t.db,
      options(
        'w1',
        async (tx, event) => {
          await record('w1')(tx, event)
          seen += 1
          if (seen === 2) {
            // Someone pulls the stop while the first batch is in flight
            await setSwitch(t.db, {
              key: OUTBOX_PAUSED_SWITCH,
              value: true,
              actor: operator,
            })
          }
        },
        { batchSize: 2 }
      )
    )
    expect(result).toMatchObject({ stopped: true, done: 2 })
    expect(await handled()).toHaveLength(2)
  })

  it('pauses one handler and keeps the others going', async () => {
    const slow = await step('a', 1, 'test.slow')
    await step('b', 1)
    const handlers = createHandlerRegistry()
      .register('test.step', record('w1'))
      .register('test.slow', record('w1'))
    await setSwitch(t.db, {
      key: handlerPausedSwitch('test.slow'),
      value: true,
      actor: operator,
    })

    const result = await drain(t.db, { ...options('w1'), handlers })

    expect(result).toMatchObject({ stopped: false, done: 1 })
    expect((await handled()).map((row) => row.aggregate_id)).toEqual(['b'])
    expect(await eventRow(slow.eventId)).toMatchObject({
      status: 'pending',
      attempts: 0,
    })

    await setSwitch(t.db, {
      key: handlerPausedSwitch('test.slow'),
      value: false,
      actor: operator,
    })
    expect(await drain(t.db, { ...options('w1'), handlers })).toMatchObject({
      done: 1,
    })
  })

  it('records who flipped a switch, and what it was before', async () => {
    await setSwitch(t.db, {
      key: OUTBOX_PAUSED_SWITCH,
      value: true,
      actor: operator,
      requestId: 'req_9',
    })
    expect(await isSwitchOn(t.db, OUTBOX_PAUSED_SWITCH)).toBe(true)
    expect(await isSwitchOn(t.db, 'never_set')).toBe(false)

    const [row] = await t.db
      .select()
      .from(systemSwitches)
      .where(eq(systemSwitches.key, OUTBOX_PAUSED_SWITCH))
    expect(row).toMatchObject({ value: true, updatedBy: 'op_morgan' })

    const audit = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.requestId, 'req_9'))
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'system.switch.changed',
      actorType: 'operator',
      actorId: 'op_morgan',
      entityId: OUTBOX_PAUSED_SWITCH,
      severity: 'high',
      before: { value: false },
      after: { value: true },
    })
  })

  it('leaves events it has no handler for untouched', async () => {
    const unknown = await step('a', 1, 'test.unknown')
    const result = await drain(t.db, options('w1'))
    expect(result).toMatchObject({ claimed: 0, done: 0 })
    expect(await eventRow(unknown.eventId)).toMatchObject({
      status: 'pending',
      attempts: 0,
    })
  })

  it('gives back what it claimed but had no time for', async () => {
    for (let n = 1; n <= 5; n += 1) await step(`agg_${n}`, 1)
    const result = await drain(
      t.db,
      options(
        'w1',
        async (tx, event) => {
          await record('w1')(tx, event)
          // Longer than the budget, so the first event uses it all up
          await new Promise((resolve) => setTimeout(resolve, 700))
        },
        { budgetMs: 600, batchSize: 5 }
      )
    )

    expect(result).toMatchObject({
      claimed: 5,
      done: 1,
      released: 4,
      outOfTime: true,
    })
    const rows = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.status, 'pending'))
    expect(rows).toHaveLength(4)
    // Being given back does not count as an attempt
    expect(rows.every((row) => row.attempts === 0 && !row.claimedBy)).toBe(true)

    expect(await drain(t.db, options('w2'))).toMatchObject({ done: 4 })
  })

  it('runs handler and completion in one transaction with the aggregate lock', async () => {
    const { eventId } = await step('a', 1)
    let insideStatus: string | undefined
    let lockHeld: boolean | undefined

    await drain(
      t.db,
      options('w1', async (tx: Tx, event: OutboxEvent) => {
        // From another connection the event still shows as processing,
        // and the aggregate lock cannot be taken
        insideStatus = (await eventRow(event.eventId)).status
        const { rows } = await t.pool.query<{ free: boolean }>(
          `SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS free`,
          ['outbox:["thing","a"]']
        )
        lockHeld = !rows[0].free
        await record('w1')(tx, event)
      })
    )

    expect(insideStatus).toBe('processing')
    expect(lockHeld).toBe(true)
    expect((await eventRow(eventId)).status).toBe('done')
  })

  it('registers one handler per type, and ships a no-op example', async () => {
    expect(outboxHandlers.types()).toContain('example.noop')
    expect(() =>
      outboxHandlers.register('example.noop', async () => {})
    ).toThrow(/already registered/)
    // Staff read each type in words (src/domain/outbox/words.ts)
    expect(
      outboxHandlers.types().filter((type) => !hasEventTypeWords(type))
    ).toEqual([])

    const { eventId } = await append(t.db, {
      aggregateType: 'example',
      aggregateId: randomUUID(),
      type: 'example.noop',
      key: '1',
    })
    const result = await drain(t.db, {
      budgetMs: 5_000,
      batchSize: 10,
      workerId: 'w1',
      handlers: outboxHandlers,
    })
    expect(result.done).toBe(1)
    expect(
      await t.db
        .select({ status: outboxEvents.status })
        .from(outboxEvents)
        .where(inArray(outboxEvents.eventId, [eventId]))
    ).toEqual([{ status: 'done' }])
  })
})

describe('a failed attempt', () => {
  afterEach(() => vi.restoreAllMocks())

  /** The JSON lines the drain logged for failed attempts. */
  const failureLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes('outbox.handler.failed'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)

  it('keeps the cause of a failed query in last_error, with its code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { eventId } = await step('a', 1)
    await drain(
      t.db,
      options('w1', async (tx) => {
        await tx.execute(sql`select 1/0`)
      })
    )

    const { lastError } = await eventRow(eventId)
    expect(lastError).toMatch(/division by zero/)
    expect(lastError).toMatch(/22012/)
    expect(lastError).toMatch(/select 1\/0/)
    expect(lastError).not.toMatch(/params:/)
  })

  it.each([
    [
      'a row the table refuses',
      (secret: string) => sql`
        INSERT INTO handled (event_id, aggregate_id, n, worker)
        VALUES (${randomUUID()}::uuid, ${secret}, ${null}, ${secret})
      `,
      /null value in column "n"/,
    ],
    [
      'a value Postgres cannot read',
      (secret: string) => sql`
        INSERT INTO handled (event_id, aggregate_id, n, worker)
        VALUES (${secret}::uuid, 'a', 1, 'w')
      `,
      /invalid input syntax for type uuid/,
    ],
  ])(
    'leaves no parameter of %s in last_error or in the log',
    async (_, statement, cause) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const secret = `acct-4111-${randomUUID()}`
      const { eventId } = await step('a', 1)

      await drain(
        t.db,
        options('w1', async (tx) => {
          await tx.execute(statement(secret))
        })
      )

      const { lastError } = await eventRow(eventId)
      expect(lastError).toMatch(cause)
      expect(lastError).not.toContain(secret)
      const lines = failureLines(log)
      expect(lines).toHaveLength(1)
      expect(lines[0].error).toBe(lastError)
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
    }
  )

  it('is logged once, with the event, the attempt and what comes next', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { eventId } = await step('a', 1)
    const failing = options(
      'w1',
      async () => {
        throw new TypeError('provider is down')
      },
      { maxAttempts: 2 }
    )

    await drain(t.db, failing)
    await makeDueNow(eventId)
    await drain(t.db, failing)

    const common = {
      event: 'outbox.handler.failed',
      eventId,
      type: 'test.step',
      aggregateType: 'thing',
      aggregateId: 'a',
      workerId: 'w1',
      error: 'TypeError: provider is down',
    }
    expect(failureLines(log)).toEqual([
      {
        ...common,
        attempt: 1,
        maxAttempts: 2,
        outcome: 'retry',
        retryInMs: expect.any(Number),
      },
      { ...common, attempt: 2, maxAttempts: 2, outcome: 'dead' },
    ])
  })

  it("keeps the handler's own error when what it threw cannot be turned into text", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { eventId } = await step('a', 1)
    const result = await drain(
      t.db,
      options('w1', async () => {
        throw new Error('the provider said no', {
          cause: Object.create(null),
        })
      })
    )

    expect(result).toMatchObject({ retried: 1, lost: 0 })
    const { lastError } = await eventRow(eventId)
    expect(lastError).toContain('the provider said no')
    expect(lastError).not.toMatch(/Cannot convert object to primitive/)
  })

  it('is logged when there is no handler for it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { eventId } = await step('a', 1)
    // A registry that lists the type, then has no handler for it
    const registry = createHandlerRegistry().register('test.step', record('w1'))
    const broken = { ...registry, get: () => undefined }

    await drain(t.db, options('w1', undefined, { handlers: broken }))

    expect(failureLines(log)).toEqual([
      expect.objectContaining({
        eventId,
        outcome: 'retry',
        error: 'Error: No handler for test.step',
      }),
    ])
  })
})
