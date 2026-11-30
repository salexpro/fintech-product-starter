import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  closeDb,
  createDb,
  createPool,
  getDb,
  type Db,
} from '~server/db/client'
import { mockProviderRecords, outboxEvents } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { mockStore } from '~server/providers/mock/store'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { kickBackgroundWork } from './kick'
import { runBackgroundWork, type BackgroundWorkResult } from './run'
import { createSweeperRegistry } from './sweepers'

// Background runs whose handlers hold a transaction and call a mock
// provider, as a transfer's will. A mock keeps its state through the
// database, so it needs a connection while the handler holds one. With
// the mocks on the app's pool, runs that overlap could hold every
// connection and wait for one more, and the instance froze until the
// connect timeout failed a handler.

let t: TestDb
const saved = {
  url: process.env.DATABASE_URL,
  poolMax: process.env.DATABASE_POOL_MAX,
}

beforeAll(async () => {
  t = await createTestDb()
  // The app's own pools, as a deployment has them: this file's
  // database, and an app pool of two
  process.env.DATABASE_URL = t.url
  process.env.DATABASE_POOL_MAX = '2'
})

afterAll(async () => {
  await closeDb()
  process.env.DATABASE_URL = saved.url
  process.env.DATABASE_POOL_MAX = saved.poolMax
  if (saved.url === undefined) delete process.env.DATABASE_URL
  if (saved.poolMax === undefined) delete process.env.DATABASE_POOL_MAX
  await t.close()
})

afterEach(() => setRouteRuntime(undefined))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const CALL = 'test.call'

/** Holds its transaction a while, then calls a mock bank. */
const callsAMock = createHandlerRegistry().register(
  CALL,
  async (_tx, event) => {
    await sleep(300)
    await mockStore('rails').create({
      reference: `mock_tr_${event.eventId}`,
      idempotencyKey: event.eventId,
      data: { amount: '10.00' },
    })
  }
)

let batch = 0

/** One event for each of `count` aggregates, so runs can take them at once. */
async function appendCalls(db: Db, count: number) {
  batch += 1
  const events = []
  for (let index = 0; index < count; index += 1) {
    events.push(
      await append(db, {
        aggregateType: 'thing',
        aggregateId: `call_${batch}_${index}`,
        type: CALL,
        key: '1',
        payload: {},
      })
    )
  }
  return events.map((event) => event.eventId)
}

/** How long a plain query, standing in for a request, waits meanwhile. */
async function queryTimeDuring(db: Db, work: Promise<unknown>) {
  // Long enough for the handlers to hold their connections
  await sleep(150)
  const started = performance.now()
  await db.execute(sql`select 1`)
  const waited = performance.now() - started
  await work
  return waited
}

async function outcomeOf(eventIds: string[]) {
  const rows = []
  for (const eventId of eventIds) {
    const [event] = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, eventId))
    const [record] = await t.db
      .select()
      .from(mockProviderRecords)
      .where(eq(mockProviderRecords.idempotencyKey, eventId))
    rows.push({
      status: event.status,
      attempts: event.attempts,
      lastError: event.lastError,
      called: Boolean(record),
    })
  }
  return rows
}

const handledOnce = {
  status: 'done',
  attempts: 1,
  lastError: null,
  called: true,
}

describe('background runs that call a mock provider', () => {
  it('overlap on an app pool of two, and no handler times out, and a request still gets a connection', async () => {
    const events = await appendCalls(getDb(), 2)

    // Two runs at once, one event each, through the app's own wiring
    const runs = Promise.all(
      [1, 2].map((n) =>
        runBackgroundWork(getDb(), {
          budgetMs: 10_000,
          workerId: `overlap:${n}:${crypto.randomUUID()}`,
          handlers: callsAMock,
          sweepers: createSweeperRegistry(),
          batchSize: 1,
        })
      )
    )
    const waited = await queryTimeDuring(getDb(), runs)

    const results: BackgroundWorkResult[] = await runs
    expect(results.map((result) => result.outbox.done)).toEqual([1, 1])
    expect(await outcomeOf(events)).toEqual([handledOnce, handledOnce])
    expect(waited).toBeLessThan(2_000)
  })

  it('run one at a time in a process when five kicks overlap, even with the mock on the same pool of five', async () => {
    // The pool the kicks run on, and nothing set for the mocks: they
    // fall back to it. Only one run at a time keeps this from freezing.
    const pool = createPool(t.url, { max: 5 })
    const db = createDb(pool)
    try {
      setRouteRuntime({ databaseConfigured: true, db })
      const events = await appendCalls(db, 5)

      let inFlight = 0
      let most = 0
      const run: typeof runBackgroundWork = async (on, options) => {
        inFlight += 1
        most = Math.max(most, inFlight)
        try {
          return await runBackgroundWork(on, {
            ...options,
            handlers: callsAMock,
            sweepers: createSweeperRegistry(),
            batchSize: 1,
          })
        } finally {
          inFlight -= 1
        }
      }

      const tasks: (() => Promise<void>)[] = []
      for (let kick = 0; kick < 5; kick += 1) {
        kickBackgroundWork({
          schedule: (task) => void tasks.push(task),
          run,
          budgetMs: 10_000,
        })
      }
      const waited = await queryTimeDuring(
        db,
        Promise.all(tasks.map((task) => task()))
      )

      expect(most).toBe(1)
      expect(await outcomeOf(events)).toEqual(Array(5).fill(handledOnce))
      expect(waited).toBeLessThan(2_000)
    } finally {
      await pool.end()
    }
  })
})

describe('the pool of the mock providers', () => {
  const mockConnections = async () => {
    const { rows } = await t.db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database()
         AND application_name = 'acme-mock-providers'
    `)
    return rows[0].count
  }

  it('is its own, on the app database, and closes with the app pool', async () => {
    await mockStore('kyc').create({
      reference: `mock_check_${crypto.randomUUID()}`,
      data: { status: 'started' },
    })
    expect(await mockConnections()).toBeGreaterThan(0)

    await closeDb()
    for (
      let tries = 0;
      tries < 50 && (await mockConnections()) > 0;
      tries += 1
    ) {
      await sleep(20)
    }
    expect(await mockConnections()).toBe(0)
  })
})
