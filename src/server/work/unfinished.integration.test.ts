import { and, eq, lte, not, sql } from 'drizzle-orm'
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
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

import type { Db } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'
import { timestamptz } from '~server/db/schema/columns'
import { append } from '~server/outbox/append'
import { drain } from '~server/outbox/drain'
import {
  createHandlerRegistry,
  type OutboxHandler,
} from '~server/outbox/handlers'
import { requeueDead } from '~server/outbox/requeue'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { runBackgroundWork } from './run'
import { createSweeperRegistry, type Sweeper } from './sweepers'
import { noUnfinishedEvent } from './unfinished'

// A flow that polls a provider, as the KYC flow does: a sweeper picks
// the records that are due and appends a poll event for each, and the
// handler of that event asks the provider. When an event of a record
// keeps failing, the outbox holds every later event of that record.
// A sweeper that did not know would keep appending one per run.

let t: TestDb

/** What the flow keeps: one row per record it is waiting on. */
const polls = pgTable('test_polls', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: text('status').notNull().default('waiting'),
  sweeps: integer('sweeps').notNull().default(0),
  nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
  /** The deadline the flow promises: it gives up after this. */
  expiresAt: timestamptz('expires_at').notNull(),
})

const AGGREGATE = 'test_poll'
const POLL = 'test_poll.check'

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  await t.db.execute(sql`
    CREATE TABLE test_polls (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      status text NOT NULL DEFAULT 'waiting',
      sweeps integer NOT NULL DEFAULT 0,
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )
  `)
})

afterAll(() => t.close())

beforeEach(async () => {
  await t.db.execute(sql`TRUNCATE outbox_events, test_polls`)
  // The drain logs each failed attempt. The tests fail some on purpose.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

/**
 * The flow's sweeper. With `guarded`, it uses noUnfinishedEvent as
 * every sweeper must; without, it is the sweeper that piled up polls.
 * It keeps the flow's deadline itself, and counts what it has to leave.
 */
function pollSweeper(guarded = true): Sweeper {
  const free = noUnfinishedEvent(AGGREGATE, polls.id)
  return {
    name: 'test.polls',
    async run(db, { now }) {
      // One small batch, in one transaction: each due row is moved a
      // step once per run
      const handled = await db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(polls)
          .where(
            and(
              eq(polls.status, 'waiting'),
              lte(polls.nextAttemptAt, now),
              guarded ? free : undefined
            )
          )
          .orderBy(polls.nextAttemptAt, polls.id)
          .limit(20)
          .for('update', { skipLocked: true })

        for (const row of due) {
          if (row.expiresAt <= now) {
            // The deadline, kept here and not only in the handler
            await tx
              .update(polls)
              .set({ status: 'expired' })
              .where(eq(polls.id, row.id))
            continue
          }
          await append(tx, {
            aggregateType: AGGREGATE,
            aggregateId: row.id,
            type: POLL,
            key: `check:${row.sweeps + 1}`,
          })
          // Due again at once, so every run of the test finds it
          await tx
            .update(polls)
            .set({ sweeps: row.sweeps + 1, nextAttemptAt: now })
            .where(eq(polls.id, row.id))
        }
        return due.length
      })

      // Overdue, and held back by an unfinished event: left for a
      // person, and counted so the run says so
      const [{ stuck }] = await db
        .select({ stuck: sql<number>`count(*)::int` })
        .from(polls)
        .where(
          and(eq(polls.status, 'waiting'), lte(polls.expiresAt, now), not(free))
        )
      return { handled, stuck }
    },
  }
}

const later = () => new Date(Date.now() + 7 * 24 * 60 * 60_000)

/**
 * A record that is due now. Its due time comes from the app's clock,
 * which the sweeper compares with: the database's own now() can run a
 * little ahead of it (a container on CI did), and a row made with it
 * would not be due yet.
 */
async function newPoll(expiresAt = later()) {
  const [row] = await t.db
    .insert(polls)
    .values({ expiresAt, nextAttemptAt: new Date(Date.now() - 1_000) })
    .returning()
  return row
}

const eventsOf = (pollId: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, AGGREGATE),
        eq(outboxEvents.aggregateId, pollId)
      )
    )
    .orderBy(outboxEvents.id)

const sweep = (db: Db, sweeper = pollSweeper()) =>
  sweeper.run(db, { now: new Date(), budgetMs: 5_000 })

/**
 * One attempt at every event that is waiting, as a run of the drain
 * would make. A failed one waits a minute, so it is tried once here.
 */
async function drainWith(handler: OutboxHandler, maxAttempts = 8) {
  await t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(outboxEvents.status, 'pending'))
  return drain(t.db, {
    budgetMs: 5_000,
    batchSize: 10,
    workerId: `test:${crypto.randomUUID()}`,
    handlers: createHandlerRegistry().register(POLL, handler),
    maxAttempts,
    random: () => 0,
    backoff: { baseMs: 60_000, factor: 1, capMs: 60_000 },
  })
}

const failing: OutboxHandler = async () => {
  throw new Error('the provider is down')
}
const succeeding: OutboxHandler = async () => {}

describe('a sweeper without the guard', () => {
  it('piles up events behind an aggregate the outbox holds', async () => {
    const poll = await newPoll()
    for (let run = 0; run < 5; run += 1) await sweep(t.db, pollSweeper(false))
    expect(await eventsOf(poll.id)).toHaveLength(5)
  })
})

describe('a sweeper with noUnfinishedEvent', () => {
  it('appends at most one event per aggregate while one is unfinished', async () => {
    const poll = await newPoll()
    const other = await newPoll()

    for (let run = 0; run < 5; run += 1) await sweep(t.db)
    expect((await eventsOf(poll.id)).map((event) => event.status)).toEqual([
      'pending',
    ])
    expect(await eventsOf(other.id)).toHaveLength(1)

    // Failing and retried: still unfinished
    await drainWith(failing)
    for (let run = 0; run < 5; run += 1) await sweep(t.db)
    expect(
      (await eventsOf(poll.id)).map((event) => [event.status, event.attempts])
    ).toEqual([['pending', 1]])

    // Dead: unfinished until a person acts
    await drainWith(failing, 2)
    for (let run = 0; run < 5; run += 1) await sweep(t.db)
    expect((await eventsOf(poll.id)).map((event) => event.status)).toEqual([
      'dead',
    ])
  })

  it('picks the row up again once its event is done', async () => {
    const poll = await newPoll()
    await sweep(t.db)
    await drainWith(succeeding)

    await sweep(t.db)
    expect((await eventsOf(poll.id)).map((event) => event.status)).toEqual([
      'done',
      'pending',
    ])
  })

  it('picks the row up again once a dead event is requeued and handled', async () => {
    const poll = await newPoll()
    await sweep(t.db)
    await drainWith(failing, 1)
    const [dead] = await eventsOf(poll.id)
    expect(dead.status).toBe('dead')

    await requeueDead(t.db, {
      eventId: dead.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    // Requeued, it is pending again: the guard still holds the row
    await sweep(t.db)
    expect(await eventsOf(poll.id)).toHaveLength(1)

    await drainWith(succeeding)
    await sweep(t.db)
    expect((await eventsOf(poll.id)).map((event) => event.status)).toEqual([
      'done',
      'pending',
    ])
  })

  it('keeps the flow deadline itself, and leaves an overdue row behind a dead event for a person', async () => {
    const blocked = await newPoll()
    await sweep(t.db)
    await drainWith(failing, 1)
    const free = await newPoll(new Date(Date.now() - 1_000))
    await t.db
      .update(polls)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(polls.id, blocked.id))

    const result = await sweep(t.db)

    // The free one is given up on by the sweeper, with no event at all
    expect(result).toEqual({ handled: 1, stuck: 1 })
    const status = async (id: string) =>
      (await t.db.select().from(polls).where(eq(polls.id, id)))[0].status
    expect(await status(free.id)).toBe('expired')
    expect(await eventsOf(free.id)).toHaveLength(0)
    // The blocked one waits, and nothing more is appended for it
    expect(await status(blocked.id)).toBe('waiting')
    expect(await eventsOf(blocked.id)).toHaveLength(1)

    // Once the dead event is requeued and handled, the deadline applies
    const [dead] = await eventsOf(blocked.id)
    await requeueDead(t.db, {
      eventId: dead.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await drainWith(succeeding)
    expect(await sweep(t.db)).toEqual({ handled: 1, stuck: 0 })
    expect(await status(blocked.id)).toBe('expired')
  })

  it('is counted in the run of background work, by sweeper and in all', async () => {
    const blocked = await newPoll()
    await sweep(t.db)
    await drainWith(failing, 1)
    await t.db
      .update(polls)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(polls.id, blocked.id))

    const result = await runBackgroundWork(t.db, {
      budgetMs: 5_000,
      workerId: `test:${crypto.randomUUID()}`,
      handlers: createHandlerRegistry(),
      sweepers: createSweeperRegistry().register(pollSweeper()),
    })

    expect(result.sweepers).toEqual([
      { name: 'test.polls', handled: 0, stuck: 1, status: 'done' },
    ])
    expect(result.stuck).toBe(1)
  })

  it('asks a question the index of unfinished events can answer', async () => {
    const plan = await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`)
      const { rows } = await tx.execute<{ 'QUERY PLAN': string }>(sql`
        EXPLAIN SELECT 1 FROM test_polls
         WHERE ${noUnfinishedEvent(AGGREGATE, polls.id)}
      `)
      return rows.map((row) => row['QUERY PLAN']).join('\n')
    })
    expect(plan).toContain('outbox_events_unfinished_idx')
  })

  it('matches the aggregate id as text, whatever the column type', async () => {
    const poll = await newPoll()
    await append(t.db, {
      aggregateType: AGGREGATE,
      aggregateId: poll.id,
      type: POLL,
      key: 'by-hand',
    })
    const free = await t.db
      .select({ id: polls.id })
      .from(polls)
      .where(noUnfinishedEvent(AGGREGATE, polls.id))
    expect(free).toEqual([])
    // Another kind of aggregate with the same id does not hold it back
    const otherKind = await t.db
      .select({ id: polls.id })
      .from(polls)
      .where(noUnfinishedEvent('something_else', polls.id))
    expect(otherKind).toEqual([{ id: poll.id }])
  })
})
