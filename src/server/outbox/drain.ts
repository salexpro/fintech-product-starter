import 'server-only'

import {
  and,
  asc,
  DrizzleQueryError,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm'

import {
  backoffDelayMs,
  DEFAULT_BACKOFF,
  type BackoffOptions,
} from '~domain/outbox/backoff'
import {
  aggregateLockKey,
  DEFAULT_MAX_ATTEMPTS,
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
  STALE_CLAIM_MS,
} from '~domain/outbox/events'
import { writeAudit } from '~server/audit/write'
import { withTx, type Db, type Tx } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'
import { switchesOn } from '~server/system/switches'

import {
  laneOf,
  type HandlerRegistry,
  type OutboxEvent,
  type OutboxLane,
} from './handlers'

export interface DrainOptions {
  /** Stop starting new work after this long. */
  budgetMs: number
  /** Most events claimed at a time. */
  batchSize: number
  /**
   * A name for this worker, recorded on the events it claims. Give each
   * run its own. Two drains that run at once under one name can start
   * each other's claims: only one of them gets to start an event, so
   * nothing runs twice, but their counts are wrong.
   */
  workerId: string
  handlers: HandlerRegistry
  /**
   * Only the types registered in this lane. Every type when left out,
   * as a test or a script drains.
   */
  lane?: OutboxLane
  /**
   * Handler runs before an event is marked dead, for the types whose
   * registration does not set its own. DEFAULT_MAX_ATTEMPTS when left
   * out.
   */
  maxAttempts?: number
  /**
   * How long a claim can go without a running handler holding its row
   * before another drain takes it back. Counted from the claim while
   * the handler has not started, and from the start of the run after.
   */
  staleClaimMs?: number
  backoff?: BackoffOptions
  /** Source of jitter, from 0 to 1. Tests pass a fixed value. */
  random?: () => number
}

export interface DrainResult {
  /** Events this run claimed. */
  claimed: number
  /** Handled and marked done. */
  done: number
  /** Failed and scheduled for another attempt. */
  retried: number
  /** Failed for the last time. */
  dead: number
  /** Claimed, then given back untouched because the budget ran out. */
  released: number
  /** Claims another worker had taken over by the time this one got there. */
  lost: number
  /**
   * Stale claims of other workers that this run put back in the queue:
   * runs whose worker stopped responding, and claims whose handler never
   * started.
   */
  reclaimed: number
  /** True when the emergency stop was on. */
  stopped: boolean
  /** True when the run ended because the budget ran out. */
  outOfTime: boolean
}

type ClaimedRow = typeof outboxEvents.$inferSelect

/**
 * Takes the lock that serializes work on one aggregate. A drain holds it
 * while it handles an event. Code that changes the same aggregate from a
 * request can take it too, to wait for a handler that is mid-flight. The
 * lock ends with the transaction, so it is safe behind a pooler.
 */
export async function lockAggregate(
  tx: Tx,
  aggregateType: string,
  aggregateId: string
) {
  const key = aggregateLockKey(aggregateType, aggregateId)
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
  )
}

/** The longest `last_error` the drain writes. */
export const MAX_ERROR_LENGTH = 500
const MAX_STATEMENT_LENGTH = 120
/** A guard against a chain of causes built without end. */
const MAX_CAUSES = 1_000

/** A Postgres error code, such as 22012 for a division by zero. */
const SQLSTATE = /^[0-9A-Z]{5}$/
/** A Node system error code, such as ECONNREFUSED or EAI_AGAIN. */
const SYSTEM_CODE = /^E[A-Z0-9_]+$/

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 3)}...` : text

/**
 * The message of one error in a chain, with nothing of the data in it.
 * A query error keeps its statement, short, and never its parameters.
 * Postgres repeats a value it could not read at the end of its message,
 * as in `invalid input syntax for type uuid: "..."`, so that part goes.
 */
function messageOf(error: Error, sqlState: string | undefined): string {
  if (error instanceof DrizzleQueryError) {
    const statement = error.query.replace(/\s+/g, ' ').trim()
    return `Failed query: ${shorten(statement, MAX_STATEMENT_LENGTH)}`
  }
  // Whatever copied a query error's message carries its parameters too
  const cut = error.message.indexOf('\nparams:')
  let message = (cut === -1 ? error.message : error.message.slice(0, cut))
    .replace(/\s+/g, ' ')
    .trim()
  if (sqlState !== undefined) {
    message = message
      .replace(/: ".*"$/, '')
      .replace(/^value ".*" is out of range/, 'value is out of range')
  }
  return message
}

/**
 * Text for a value that is not an Error. String() throws for an object
 * with no prototype or a toString that throws, and a description that
 * throws would replace the handler's own failure with its own.
 */
function textOf(value: unknown): string {
  try {
    return String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function describeOne(error: unknown): string {
  if (!(error instanceof Error)) return textOf(error)
  const raw = (error as { code?: unknown }).code
  const code =
    typeof raw === 'string' && (SQLSTATE.test(raw) || SYSTEM_CODE.test(raw))
      ? raw
      : undefined
  const sqlState = code !== undefined && SQLSTATE.test(code) ? code : undefined
  const message = messageOf(error, sqlState)
  return `${error.name}: ${message}${code ? ` [${code}]` : ''}`
}

/**
 * The error that says what happened. An AggregateError with no message
 * of its own, as Node throws when no address of a host answers, says
 * it through the first of the errors it holds.
 */
function speaking(error: unknown): unknown {
  if (
    error instanceof AggregateError &&
    error.message === '' &&
    error.errors.length > 0
  ) {
    return error.errors[0]
  }
  return error
}

/**
 * What a failed attempt records in `last_error` and logs: the cause
 * first, then what it came through. A query that failed reads
 * `error: division by zero [22012]; via Error: Failed query: select 1/0`.
 *
 * It follows `error.cause` down to the error that started it, because a
 * query error's own message says only which statement failed. Each
 * error keeps its code, a Postgres one such as 22012 or a Node one such
 * as ECONNREFUSED, and an AggregateError with no message of its own is
 * read through the first error it holds. It never
 * holds the parameters of a query: they can be anything a flow stored,
 * and the column is read by people and kept with the event. It walks
 * the whole chain and stays within MAX_ERROR_LENGTH: the root comes
 * first, then the wrappers nearest to it, so what is cut when it is too
 * long is the outermost.
 */
export function describeError(error: unknown): string {
  try {
    return describeChain(error)
  } catch {
    // Something in the error itself threw, such as a getter. The
    // failure is still recorded, if not described.
    return 'An error that could not be described'
  }
}

function describeChain(error: unknown): string {
  const chain: unknown[] = []
  for (
    let current: unknown = error;
    current !== undefined && current !== null && chain.length < MAX_CAUSES;
    current = current instanceof Error ? current.cause : undefined
  ) {
    current = speaking(current)
    if (chain.includes(current)) break
    chain.push(current)
  }
  // Root first, then outwards, until there is no room left
  const parts: string[] = []
  let length = 0
  for (const link of chain.reverse()) {
    if (length > MAX_ERROR_LENGTH) break
    const part =
      parts.length === 0 ? describeOne(link) : `via ${describeOne(link)}`
    parts.push(part)
    length += part.length + 2
  }
  const text = parts.join('; ')
  // A text column cannot hold a NUL or half a surrogate pair either
  return shorten(
    text.toWellFormed().replaceAll('\u0000', '\uFFFD'),
    MAX_ERROR_LENGTH
  )
}

/**
 * Where an error was thrown, for a log line: the frames of its stack,
 * without the message the stack starts with. That message is the raw
 * one, which for a failed query holds its parameters. Log it next to
 * describeError(error).
 */
export function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== 'string') {
    return undefined
  }
  const frames = error.stack.split('\n').filter((line) => /^\s+at /.test(line))
  return frames.length > 0 ? frames.join('\n') : undefined
}

/**
 * Puts back stale claims, then claims a batch.
 *
 * Only the first unfinished event of an aggregate can be claimed, which
 * is what keeps an aggregate's events in order across workers. FOR
 * UPDATE SKIP LOCKED lets several drains run this at once without
 * waiting on each other or claiming the same row.
 *
 * Claiming is not an attempt. The attempt is counted by start(), when
 * the handler of the event is about to run.
 */
async function claim(
  db: Db,
  options: Required<
    Pick<DrainOptions, 'batchSize' | 'workerId' | 'staleClaimMs'>
  > & { maxAttemptsSql: SQL },
  types: string[]
) {
  return withTx(db, async (tx) => {
    // A handler that is still running holds a lock on its event row, so
    // SKIP LOCKED leaves its claim alone however old it is. The other
    // claims of its batch are not locked while they wait their turn.
    //
    // - A claim whose handler never started goes back as it was. No
    //   attempt was counted for it, so it is never marked dead here.
    // - A run that started and then lost its worker has used its
    //   attempt, and the event is dead if that was the last one.
    //
    // A run starts after its claim, so the claimed_at test holds for
    // started runs too, and it lets the claimed index do the work.
    const reclaimed = await tx.execute<{ id: string; status: string }>(sql`
      WITH stale AS (
        SELECT s.id, s.started_at IS NOT NULL AS started
          FROM outbox_events s
         WHERE s.status = 'processing'
           AND s.claimed_at < now() - ${options.staleClaimMs} * interval '1 millisecond'
           AND (s.started_at IS NULL
                OR s.started_at < now() - ${options.staleClaimMs} * interval '1 millisecond')
           FOR UPDATE SKIP LOCKED
      )
      UPDATE outbox_events e
         SET status = CASE WHEN stale.started AND e.attempts >= ${options.maxAttemptsSql}
                           THEN 'dead' ELSE 'pending' END,
             next_attempt_at = now(),
             last_error = CASE WHEN stale.started
                               THEN 'The worker ' || e.claimed_by || ' stopped responding'
                               ELSE e.last_error END,
             claimed_by = NULL,
             claimed_at = NULL,
             started_at = NULL
        FROM stale
       WHERE e.id = stale.id
      RETURNING e.id::text AS id, e.status
    `)
    for (const row of reclaimed.rows) {
      if (row.status === 'dead') await auditDead(tx, BigInt(row.id))
    }

    if (types.length === 0) {
      return { rows: [] as ClaimedRow[], reclaimed: reclaimed.rows.length }
    }

    const typeList = sql.join(
      types.map((type) => sql`${type}`),
      sql`, `
    )
    const claimed = await tx.execute<{ id: string }>(sql`
      WITH due AS (
        SELECT e.id
          FROM outbox_events e
         WHERE e.status = 'pending'
           AND e.next_attempt_at <= now()
           AND e.type IN (${typeList})
           AND NOT EXISTS (
                 SELECT 1
                   FROM outbox_events earlier
                  WHERE earlier.aggregate_type = e.aggregate_type
                    AND earlier.aggregate_id = e.aggregate_id
                    AND earlier.id < e.id
                    AND earlier.status <> 'done'
               )
         ORDER BY e.id
         LIMIT ${options.batchSize}
           FOR UPDATE OF e SKIP LOCKED
      )
      UPDATE outbox_events e
         SET status = 'processing',
             claimed_by = ${options.workerId},
             claimed_at = now()
        FROM due
       WHERE e.id = due.id
      RETURNING e.id::text AS id
    `)

    const ids = claimed.rows.map((row) => BigInt(row.id))
    const rows =
      ids.length === 0
        ? []
        : await tx
            .select()
            .from(outboxEvents)
            .where(inArray(outboxEvents.id, ids))
            .orderBy(asc(outboxEvents.id))
    return { rows, reclaimed: reclaimed.rows.length }
  })
}

async function auditDead(tx: Tx, id: bigint) {
  const [event] = await tx
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.id, id))
  await writeAudit(tx, {
    actor: { type: 'system' },
    action: 'outbox.event.dead',
    entity: { type: 'outbox_event', id: event.eventId },
    severity: 'high',
    trigger: 'system',
    after: {
      type: event.type,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      attempts: event.attempts,
      lastError: event.lastError,
    },
  })
}

/**
 * This worker's claim on a row whose handler has not started, as a
 * WHERE clause. start() sets started_at, so a claim can start once.
 */
const waitingForMe = (row: ClaimedRow, workerId: string) =>
  and(
    eq(outboxEvents.id, row.id),
    eq(outboxEvents.status, 'processing'),
    eq(outboxEvents.claimedBy, workerId),
    isNull(outboxEvents.startedAt)
  )

/** This worker's run of a row, once start() has counted it, as a WHERE clause. */
const stillMine = (row: ClaimedRow, workerId: string) =>
  and(
    eq(outboxEvents.id, row.id),
    eq(outboxEvents.status, 'processing'),
    eq(outboxEvents.claimedBy, workerId),
    isNotNull(outboxEvents.startedAt),
    // The attempt count changes each time a run starts, so this no
    // longer matches once someone else has started the event again
    eq(outboxEvents.attempts, row.attempts)
  )

/**
 * Counts the attempt and marks the run started, in a statement of its
 * own that commits before the handler's transaction opens. A handler
 * that kills its worker rolls back only its own transaction, so its
 * attempt stays counted, and an event that kills every worker that runs
 * it still ends up dead. Returns the row as it now is, or nothing when
 * the claim is no longer this worker's.
 */
async function start(
  db: Db,
  row: ClaimedRow,
  workerId: string
): Promise<ClaimedRow | undefined> {
  const [started] = await db
    .update(outboxEvents)
    .set({
      attempts: sql`${outboxEvents.attempts} + 1`,
      startedAt: sql`now()`,
    })
    .where(waitingForMe(row, workerId))
    .returning()
  return started
}

const toEvent = (row: ClaimedRow): OutboxEvent => ({
  id: row.id,
  eventId: row.eventId,
  aggregateType: row.aggregateType,
  aggregateId: row.aggregateId,
  type: row.type,
  payload: row.payload,
  attempt: row.attempts,
  requeues: row.requeues,
  createdAt: row.createdAt,
})

/**
 * Handles pending outbox events until there are none left, the budget
 * runs out or the emergency stop is on.
 *
 * Each event is handled in its own transaction, under a transaction
 * scoped advisory lock on its aggregate. The handler's writes and the
 * event being marked done commit together, so an event's effects are
 * applied once even when two workers end up with the same event.
 *
 * - An attempt is counted when its handler starts, in a commit of its
 *   own, not when the event is claimed.
 * - A handler that throws is retried later, with a wait that grows per
 *   attempt, and the event is marked `dead` after `maxAttempts`.
 * - A dead event holds back the later events of its aggregate until an
 *   operator requeues it, so steps never run out of order.
 * - A claim that is `staleClaimMs` old and that no running handler
 *   holds is put back in the queue. The time counts from the claim,
 *   and from the start of the run once the handler has started. If the
 *   handler never started, the event goes back with no attempt used
 *   and is never marked dead for it. If it started and its worker
 *   stopped responding, the attempt counts.
 * - A handler that throws has its failure recorded before its event is
 *   let go, so a run that was merely slow and then failed keeps its own
 *   error and its wait.
 * - The `outbox_paused` switch stops every drain. A switch per event
 *   type stops one handler.
 * - Event types with no registered handler are left alone.
 *
 * Any number of drains can run at once: inline after a write, from a
 * status poll, from a scheduled tick. See ADR 0007.
 */
export async function drain(
  db: Db,
  options: DrainOptions
): Promise<DrainResult> {
  const defaultAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  // A type registered with attempts of its own keeps them, on a run and
  // when a stale run of it is taken back
  const maxAttemptsOf = (type: string) =>
    options.handlers.optionsOf(type).maxAttempts ?? defaultAttempts
  const ownAttempts = options.handlers
    .types()
    .filter(
      (type) => options.handlers.optionsOf(type).maxAttempts !== undefined
    )
  const settings = {
    batchSize: options.batchSize,
    workerId: options.workerId,
    staleClaimMs: options.staleClaimMs ?? STALE_CLAIM_MS,
    maxAttemptsSql:
      ownAttempts.length === 0
        ? sql`${defaultAttempts}`
        : sql`(case e.type ${sql.join(
            ownAttempts.map(
              (type) => sql`when ${type} then ${maxAttemptsOf(type)}::integer`
            ),
            sql` `
          )} else ${defaultAttempts}::integer end)`,
  }
  const backoff = options.backoff ?? DEFAULT_BACKOFF
  const random = options.random ?? Math.random
  const deadline = Date.now() + options.budgetMs
  const result: DrainResult = {
    claimed: 0,
    done: 0,
    retried: 0,
    dead: 0,
    released: 0,
    lost: 0,
    reclaimed: 0,
    stopped: false,
    outOfTime: false,
  }

  const allTypes = options.handlers
    .types()
    .filter(
      (type) =>
        options.lane === undefined ||
        laneOf(options.handlers, type) === options.lane
    )
  const switchKeys = [
    OUTBOX_PAUSED_SWITCH,
    ...allTypes.map(handlerPausedSwitch),
  ]

  for (;;) {
    if (Date.now() >= deadline) {
      result.outOfTime = true
      break
    }

    // Read the switches before every batch, so a stop takes effect
    // within one batch on every worker.
    const on = await switchesOn(db, switchKeys)
    if (on.has(OUTBOX_PAUSED_SWITCH)) {
      result.stopped = true
      break
    }
    const types = allTypes.filter((type) => !on.has(handlerPausedSwitch(type)))

    const batch = await claim(db, settings, types)
    result.reclaimed += batch.reclaimed
    result.claimed += batch.rows.length
    if (batch.rows.length === 0) break

    for (const [index, row] of batch.rows.entries()) {
      if (Date.now() >= deadline) {
        const rest = batch.rows.slice(index)
        const released = await release(db, rest, settings.workerId)
        result.released += released
        // The others were taken over while a slow handler ran
        result.lost += rest.length - released
        result.outOfTime = true
        break
      }

      const started = await start(db, row, settings.workerId)
      if (!started) {
        result.lost += 1
        continue
      }

      const onFailure = {
        workerId: settings.workerId,
        maxAttempts: maxAttemptsOf(started.type),
        delayMs: backoffDelayMs(started.attempts, random(), backoff),
      }
      let outcome = await handle(db, started, options, onFailure)
      // The run's own transaction could not record what happened (the
      // connection dropped, or there is no handler), so record it apart
      if (typeof outcome === 'object') {
        outcome = await fail(db, started, outcome.error, onFailure)
      }
      if (outcome === 'done') result.done += 1
      else if (outcome === 'dead') result.dead += 1
      else if (outcome === 'retry') result.retried += 1
      else result.lost += 1
    }
    if (result.outOfTime) break
  }

  return result
}

interface FailureSettings {
  workerId: string
  maxAttempts: number
  delayMs: number
}

type Recorded = 'retry' | 'dead' | 'lost'

async function handle(
  db: Db,
  row: ClaimedRow,
  options: DrainOptions,
  onFailure: FailureSettings
): Promise<'done' | Recorded | { error: unknown }> {
  const handler = options.handlers.get(row.type)
  if (!handler) return { error: new Error(`No handler for ${row.type}`) }

  try {
    const result = await withTx(db, async (tx): Promise<HandledRun> => {
      // Lock the row and check the run is still this worker's. If the
      // run went stale and someone else took the event, leave it.
      const [current] = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(stillMine(row, onFailure.workerId))
        .for('update')
      if (!current) return { outcome: 'lost' }

      // Then wait for the aggregate. The row lock is held while this
      // worker waits, so the reclaim does not take it for a dead one.
      await lockAggregate(tx, row.aggregateType, row.aggregateId)

      // The handler runs in a savepoint. If it throws, its own writes
      // are undone and this transaction goes on, still holding the row
      // lock, to record the failure. No other drain can take the event
      // between the error and its record, however long the run was.
      let failure: { error: unknown } | undefined
      try {
        await tx.transaction((savepoint) => handler(savepoint, toEvent(row)))
      } catch (error) {
        failure = { error }
      }
      if (failure) {
        return {
          outcome: await recordFailure(tx, row, failure.error, onFailure),
          failure,
        }
      }

      await tx
        .update(outboxEvents)
        .set({
          status: 'done',
          processedAt: new Date(),
          claimedBy: null,
          claimedAt: null,
          startedAt: null,
          lastError: null,
        })
        .where(eq(outboxEvents.id, row.id))
      return { outcome: 'done' }
    })
    // Logged once the record of the failure has committed
    if (result.failure && result.outcome !== 'done') {
      logFailedAttempt(row, result.failure.error, result.outcome, onFailure)
    }
    return result.outcome
  } catch (error) {
    return { error }
  }
}

/** What one run of a handler came to, and the error if it threw. */
interface HandledRun {
  outcome: 'done' | Recorded
  failure?: { error: unknown }
}

/**
 * One line per failed attempt, in the JSON style of the other events:
 * which event, which attempt, what happens next, and the described
 * error. Like `last_error`, it never holds a query's parameters.
 */
function logFailedAttempt(
  row: ClaimedRow,
  error: unknown,
  outcome: Recorded,
  settings: FailureSettings
) {
  console.error(
    JSON.stringify({
      event: 'outbox.handler.failed',
      eventId: row.eventId,
      type: row.type,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      workerId: settings.workerId,
      attempt: row.attempts,
      maxAttempts: settings.maxAttempts,
      // retry: it runs again after the wait. dead: that was the last
      // attempt. lost: another drain had taken the event over.
      outcome,
      retryInMs: outcome === 'retry' ? settings.delayMs : undefined,
      error: describeError(error),
    })
  )
}

/** Records a failed attempt: schedule the next one, or give up. */
async function recordFailure(
  tx: Tx,
  row: ClaimedRow,
  error: unknown,
  options: FailureSettings
): Promise<Recorded> {
  const isLast = row.attempts >= options.maxAttempts
  const updated = await tx
    .update(outboxEvents)
    .set({
      status: isLast ? 'dead' : 'pending',
      // The wait starts when the run failed. now() is the time this
      // transaction began, which is before the handler ran: after a
      // slow handler the event would be due again at once.
      nextAttemptAt: sql`clock_timestamp() + ${options.delayMs} * interval '1 millisecond'`,
      lastError: describeError(error),
      claimedBy: null,
      claimedAt: null,
      startedAt: null,
    })
    .where(stillMine(row, options.workerId))
    .returning({ id: outboxEvents.id })
  if (updated.length === 0) return 'lost'
  if (!isLast) return 'retry'
  await auditDead(tx, row.id)
  return 'dead'
}

/**
 * Records a failure in a transaction of its own, for a run whose own
 * transaction could not. The row is not locked in between, so another
 * drain may have taken the event; then this one reports it lost.
 */
async function fail(
  db: Db,
  row: ClaimedRow,
  error: unknown,
  options: FailureSettings
): Promise<Recorded> {
  const outcome = await withTx(db, (tx) =>
    recordFailure(tx, row, error, options)
  )
  logFailedAttempt(row, error, outcome, options)
  return outcome
}

/**
 * Gives back claims whose handler has not started. No attempt was
 * counted for them, so there is nothing to undo. Returns how many were
 * still this worker's to give back.
 */
async function release(db: Db, rows: ClaimedRow[], workerId: string) {
  let released = 0
  for (const row of rows) {
    const updated = await db
      .update(outboxEvents)
      .set({
        status: 'pending',
        claimedBy: null,
        claimedAt: null,
      })
      .where(waitingForMe(row, workerId))
      .returning({ id: outboxEvents.id })
    released += updated.length
  }
  return released
}
