import 'server-only'

import { and, desc, eq, getTableColumns, is, ne, type SQL } from 'drizzle-orm'
import { PgTimestamp, type PgColumn, type PgTable } from 'drizzle-orm/pg-core'

import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { writeAudit } from '~server/audit/write'
import type { Db, Tx } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'
import { describeError } from '~server/describe-error'
import { withRouteRuntime } from '~server/http/runtime'
import { drain } from '~server/outbox/drain'
import { createHandlerRegistry, outboxHandlers } from '~server/outbox/handlers'
import { mockSettleSeconds } from '~server/providers/mock'
import { newWorkerId, runBackgroundWork } from '~server/work'

/**
 * How the demo world is built: on a clock of its own, inside the
 * transaction of the reset, with background work driven by hand.
 *
 * The stories create records through the app's own functions, as a
 * route would, and then move the clock on and run background work, as
 * the scheduled tick would. The handlers and the sweepers read the
 * world's clock, and the mock providers keep their records in the
 * reset's transaction (withRouteRuntime), so everything the world
 * holds is written together or not at all. A row whose time the
 * database would fill in gets the world's (datedTx).
 *
 * Code that opens a transaction of its own, such as the outbox drain,
 * a sweeper or the seed of the personas, is handed the reset's
 * transaction as its database. Each transaction it opens is then a
 * savepoint of the reset's.
 */

/**
 * How many seconds people take between two things, one after the other.
 * Nobody acts on the beat.
 */
const PAUSES = [14, 9, 22, 6, 17, 11, 26, 8]

/** The world's clock. It only moves forward. */
export class WorldClock {
  #at: number
  #pauses = 0

  constructor(start: Date) {
    this.#at = start.getTime()
  }

  get now(): Date {
    return new Date(this.#at)
  }

  /** Moves the clock to `at`, which is not earlier than it is now. */
  moveTo(at: Date): void {
    if (at.getTime() < this.#at) {
      throw new Error('The clock of the demo world only moves forward')
    }
    this.#at = at.getTime()
  }

  advance(ms: number): void {
    this.moveTo(new Date(this.#at + ms))
  }

  /** Moves on by the moment somebody takes before the next thing. */
  pause(): void {
    this.advance(PAUSES[this.#pauses % PAUSES.length] * 1000)
    this.#pauses += 1
  }
}

export interface World {
  /** The reset's transaction. */
  tx: Tx
  /**
   * The same transaction, for code that takes a database and opens
   * transactions of its own: each one becomes a savepoint of it.
   */
  db: Db
  clock: WorldClock
  /** How long one round of the stories waits: long enough for every mock. */
  stepMs: number
}

/**
 * How long one round waits, in milliseconds: past the delay of every
 * mock, and past the 30 seconds between the first checks of a settled
 * deposit for a return, so a late return arrives in the round after.
 */
export function worldStepMs(settleSeconds: number = mockSettleSeconds()) {
  return Math.max(settleSeconds + 5, 35) * 1000
}

/** Something used the world's transaction after the world was built. */
export class WorldClosedError extends Error {
  override name = 'WorldClosedError'
  constructor() {
    super('The demo world is built: nothing may use its transaction any more.')
  }
}

/** The methods of a Drizzle database or transaction that reach Postgres. */
const QUERY_METHODS = new Set<PropertyKey>([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  'with',
  '$with',
  '$count',
  'refreshMaterializedView',
])

/**
 * `tx`, refusing every query once `open` says false. A provider call
 * that misses its deadline is let go, not stopped, and a mock's late
 * statement would otherwise run on the connection of a transaction
 * that has ended, which the pool may by then have handed to another
 * request.
 */
export function closableTx(tx: Tx, open: () => boolean): Tx {
  return new Proxy(tx, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target)
      if (typeof value !== 'function' || !QUERY_METHODS.has(property)) {
        return value
      }
      return (...args: unknown[]) => {
        if (!open()) throw new WorldClosedError()
        return (value as (...rest: unknown[]) => unknown).apply(target, args)
      }
    },
  })
}

/** A row on its way into a table, by the names of its columns in the code. */
export type NewRow = Record<string, unknown>

/** The time a new row gets where the database would give it its own. */
export type TimeOf = (table: PgTable, row: NewRow) => Date | SQL

/**
 * The one time a drain compares with the database's own clock. It stays
 * the database's, or an event of a world that is built ahead of that clock
 * would never be due.
 */
const OF_THE_DATABASE: PgColumn = outboxEvents.nextAttemptAt

/**
 * `row` with a time in every column that has none and that the database
 * would fill in with now(). No other kind of default is on a time here.
 */
export function withTimes(table: PgTable, row: NewRow, timeOf: TimeOf): NewRow {
  const dated = { ...row }
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (!is(column, PgTimestamp) || !column.hasDefault) continue
    if (column === OF_THE_DATABASE) continue
    dated[key] ??= timeOf(table, row)
  }
  return dated
}

/**
 * `tx`, giving every row it inserts the time of `timeOf` where the
 * database would give it its own. The steps of a timeline, the journals,
 * the audit log and the outbox leave their time to the database, and
 * there every row of the world would have the moment of the reset.
 */
export function datedTx(tx: Tx, timeOf: TimeOf): Tx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === 'insert') {
        return (table: PgTable) => {
          const builder = target.insert(table)
          const values = builder.values.bind(builder) as (
            rows: NewRow | NewRow[]
          ) => unknown
          const dated = (row: NewRow) => withTimes(table, row, timeOf)
          return Object.assign(builder, {
            values: (rows: NewRow | NewRow[]) =>
              values(Array.isArray(rows) ? rows.map(dated) : dated(rows)),
          })
        }
      }
      if (property === 'transaction') {
        // A savepoint is a transaction of its own to Drizzle
        return (work: (savepoint: Tx) => Promise<unknown>) =>
          target.transaction((savepoint) => work(datedTx(savepoint, timeOf)))
      }
      return Reflect.get(target, property, target) as unknown
    },
  })
}

/**
 * Runs `story` as part of the world in `tx`, on a clock that starts at
 * `start`. The clock, and the database the routes' code and the mocks
 * reach, are seen only by the story and what it awaits, never by
 * another request. Every row it adds is dated by that clock (datedTx).
 * Once the story has settled, that database refuses every query
 * (closableTx).
 */
export async function inWorld<T>(
  tx: Tx,
  start: Date,
  story: (world: World) => Promise<T>
): Promise<T> {
  let open = true
  const clock = new WorldClock(start)
  const guarded = datedTx(
    closableTx(tx, () => open),
    () => clock.now
  )
  // A transaction runs the same queries as the pool, and its own
  // `transaction` opens a savepoint, which is what nested work needs
  const db = guarded as unknown as Db
  const world: World = { tx: guarded, db, clock, stepMs: worldStepMs() }
  try {
    return await withRouteRuntime(
      { now: () => world.clock.now, db, mockProviderDb: db, immediateDb: db },
      () => story(world)
    )
  } finally {
    open = false
  }
}

/** Rounds of background work after which it should have settled. */
const MAX_RUNS = 20

/** A budget no run of the world comes near. */
const RUN_BUDGET_MS = 120_000

/**
 * Runs background work until it has nothing left to do at the world's
 * present moment: the outbox drained, then every sweeper, again and
 * again, as the tick would. A sweeper that fails, or an event that
 * dies, stops the build.
 *
 * A run drains the outbox to its end before the sweepers look. So when
 * no sweeper has moved anything, there is nothing left, and one more run
 * would only cost the reset another fifty round trips.
 */
export async function runWork(world: World): Promise<void> {
  for (let run = 0; run < MAX_RUNS; run += 1) {
    const result = await runBackgroundWork(world.db, {
      budgetMs: RUN_BUDGET_MS,
      workerId: newWorkerId('demo-world'),
      now: () => world.clock.now,
      // The world is watched once it is there. Meanwhile each look would
      // cost the reset another thirty round trips
      isWatched: false,
    })
    if (result.failed > 0 || result.outbox.dead > 0) {
      throw new Error(
        'Background work failed while the demo world was built. The log has the error.'
      )
    }
    if (result.outOfTime || result.stopped) {
      throw new Error('Background work stopped while the demo world was built')
    }
    if (result.handled === 0) return
  }
  throw new Error(
    'Background work did not settle while the demo world was built'
  )
}

/** Moves the clock on by one round, then runs background work. */
export async function nextRound(
  world: World,
  roundMs: number = world.stepMs
): Promise<void> {
  world.clock.advance(roundMs)
  await runWork(world)
}

/**
 * Hands the outbox's events to their handlers, and runs no sweeper.
 * For a record that must be handed over and then left alone, as one
 * nobody asked about again. Events of the types in `leave` stay
 * pending, for the next run of background work.
 */
export async function drainOnly(
  world: World,
  leave: readonly string[] = []
): Promise<void> {
  const handlers = createHandlerRegistry()
  for (const type of outboxHandlers.types()) {
    if (leave.includes(type)) continue
    handlers.register(
      type,
      outboxHandlers.get(type)!,
      outboxHandlers.optionsOf(type)
    )
  }
  const result = await drain(world.db, {
    budgetMs: RUN_BUDGET_MS,
    batchSize: 20,
    workerId: newWorkerId('demo-world'),
    handlers,
  })
  if (result.dead > 0 || result.retried > 0 || result.outOfTime) {
    throw new Error('An outbox event failed while the demo world was built')
  }
}

/** The unfinished outbox event of a record: the one that holds it. */
async function unfinishedEventOf(
  world: World,
  aggregateType: string,
  aggregateId: string
) {
  const [event] = await world.tx
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        eq(outboxEvents.aggregateId, aggregateId),
        ne(outboxEvents.status, 'done')
      )
    )
    .orderBy(desc(outboxEvents.id))
    .limit(1)
  if (!event) {
    throw new Error(
      `The ${aggregateType} ${aggregateId} has no unfinished outbox event`
    )
  }
  return event
}

const maxAttemptsOf = (type: string) =>
  outboxHandlers.optionsOf(type).maxAttempts ?? DEFAULT_MAX_ATTEMPTS

/**
 * Lets the outbox's retries of a record's pending event run out before
 * it has run: its next run is its last. A provider that is down for
 * every try takes the outbox an hour or two of waits to give up on,
 * which a build cannot spend. So the event is given the attempts it
 * would have used by then, as the integration tests do, and the next
 * run of background work makes its last attempt for real: the handler
 * parks the record, as it does in production.
 */
export async function onItsLastTry(
  world: World,
  aggregateType: string,
  aggregateId: string
): Promise<void> {
  const event = await unfinishedEventOf(world, aggregateType, aggregateId)
  if (event.status !== 'pending' || event.attempts !== 0) {
    throw new Error(`The ${event.type} event of ${aggregateId} has run already`)
  }
  await world.tx
    .update(outboxEvents)
    .set({ attempts: maxAttemptsOf(event.type) - 1 })
    .where(eq(outboxEvents.id, event.id))
}

/**
 * Marks the unfinished event of a record dead, as the drain leaves an
 * event whose every attempt failed, with the error of the last one and
 * the audit row the drain writes. Every attempt would take the outbox
 * an hour or two of waits, so this is set directly, as the integration
 * tests do.
 */
export async function markEventDead(
  world: World,
  aggregateType: string,
  aggregateId: string,
  lastError: unknown
): Promise<void> {
  const event = await unfinishedEventOf(world, aggregateType, aggregateId)
  const attempts = maxAttemptsOf(event.type)
  const [dead] = await world.tx
    .update(outboxEvents)
    .set({ status: 'dead', attempts, lastError: describeError(lastError) })
    .where(eq(outboxEvents.id, event.id))
    .returning()
  await writeAudit(world.tx, {
    actor: { type: 'system' },
    action: 'outbox.event.dead',
    entity: { type: 'outbox_event', id: dead.eventId },
    severity: 'high',
    trigger: 'system',
    after: {
      type: dead.type,
      aggregateType: dead.aggregateType,
      aggregateId: dead.aggregateId,
      attempts: dead.attempts,
      lastError: dead.lastError,
    },
  })
}
