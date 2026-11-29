import 'server-only'

import { and, asc, eq, inArray, sql } from 'drizzle-orm'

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

import type { HandlerRegistry, OutboxEvent } from './handlers'

export interface DrainOptions {
  /** Stop starting new work after this long. */
  budgetMs: number
  /** Most events claimed at a time. */
  batchSize: number
  /** A name for this worker, recorded on the events it claims. */
  workerId: string
  handlers: HandlerRegistry
  /** Attempts before an event is marked dead. */
  maxAttempts?: number
  /** Age at which a claim is taken to be abandoned. */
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
  /** Stale claims of other workers that this run put back in the queue. */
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

const describeError = (error: unknown) =>
  (error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error)
  ).slice(0, 500)

/**
 * Puts back claims whose worker has gone quiet, then claims a batch.
 *
 * Only the first unfinished event of an aggregate can be claimed, which
 * is what keeps an aggregate's events in order across workers. FOR
 * UPDATE SKIP LOCKED lets several drains run this at once without
 * waiting on each other or claiming the same row.
 */
async function claim(
  db: Db,
  options: Required<
    Pick<
      DrainOptions,
      'batchSize' | 'workerId' | 'maxAttempts' | 'staleClaimMs'
    >
  >,
  types: string[]
) {
  return withTx(db, async (tx) => {
    // A handler that is still running holds a lock on its event row, so
    // SKIP LOCKED leaves its claim alone however old it is.
    const reclaimed = await tx.execute<{ id: string; status: string }>(sql`
      UPDATE outbox_events e
         SET status = CASE WHEN e.attempts >= ${options.maxAttempts}
                           THEN 'dead' ELSE 'pending' END,
             next_attempt_at = now(),
             last_error = 'The worker ' || e.claimed_by || ' stopped responding',
             claimed_by = NULL,
             claimed_at = NULL
       WHERE e.id IN (
               SELECT s.id
                 FROM outbox_events s
                WHERE s.status = 'processing'
                  AND s.claimed_at < now() - ${options.staleClaimMs} * interval '1 millisecond'
                  FOR UPDATE SKIP LOCKED
             )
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
             claimed_at = now(),
             attempts = e.attempts + 1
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

/** This worker's claim on a row, as a WHERE clause. */
const stillMine = (row: ClaimedRow, workerId: string) =>
  and(
    eq(outboxEvents.id, row.id),
    eq(outboxEvents.status, 'processing'),
    eq(outboxEvents.claimedBy, workerId),
    // The attempt count changes when someone else claims it again
    eq(outboxEvents.attempts, row.attempts)
  )

const toEvent = (row: ClaimedRow): OutboxEvent => ({
  id: row.id,
  eventId: row.eventId,
  aggregateType: row.aggregateType,
  aggregateId: row.aggregateId,
  type: row.type,
  payload: row.payload,
  attempt: row.attempts,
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
 * - A handler that throws is retried later, with a wait that grows per
 *   attempt, and the event is marked `dead` after `maxAttempts`.
 * - A dead event holds back the later events of its aggregate until an
 *   operator requeues it, so steps never run out of order.
 * - A claim older than `staleClaimMs` whose worker is gone is put back
 *   in the queue.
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
  const settings = {
    batchSize: options.batchSize,
    workerId: options.workerId,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    staleClaimMs: options.staleClaimMs ?? STALE_CLAIM_MS,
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

  const allTypes = options.handlers.types()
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
        result.released += await release(
          db,
          batch.rows.slice(index),
          settings.workerId
        )
        result.outOfTime = true
        break
      }

      const outcome = await handle(db, row, options, settings.workerId)
      if (outcome === 'done') {
        result.done += 1
      } else if (outcome === 'lost') {
        result.lost += 1
      } else {
        const next = await fail(db, row, outcome.error, {
          workerId: settings.workerId,
          maxAttempts: settings.maxAttempts,
          delayMs: backoffDelayMs(row.attempts, random(), backoff),
        })
        if (next === 'dead') result.dead += 1
        else if (next === 'retry') result.retried += 1
        else result.lost += 1
      }
    }
    if (result.outOfTime) break
  }

  return result
}

async function handle(
  db: Db,
  row: ClaimedRow,
  options: DrainOptions,
  workerId: string
): Promise<'done' | 'lost' | { error: unknown }> {
  const handler = options.handlers.get(row.type)
  if (!handler) return { error: new Error(`No handler for ${row.type}`) }

  try {
    return await withTx(db, async (tx) => {
      // Lock the row and check the claim is still this worker's. If the
      // claim went stale and someone else took the event, leave it.
      const [current] = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(stillMine(row, workerId))
        .for('update')
      if (!current) return 'lost'

      // Then wait for the aggregate. The row lock is held while this
      // worker waits, so the reclaim does not take it for a dead one.
      await lockAggregate(tx, row.aggregateType, row.aggregateId)

      await handler(tx, toEvent(row))

      await tx
        .update(outboxEvents)
        .set({
          status: 'done',
          processedAt: new Date(),
          claimedBy: null,
          claimedAt: null,
          lastError: null,
        })
        .where(eq(outboxEvents.id, row.id))
      return 'done'
    })
  } catch (error) {
    return { error }
  }
}

/** Records a failed attempt: schedule the next one, or give up. */
async function fail(
  db: Db,
  row: ClaimedRow,
  error: unknown,
  options: { workerId: string; maxAttempts: number; delayMs: number }
): Promise<'retry' | 'dead' | 'lost'> {
  const isLast = row.attempts >= options.maxAttempts
  return withTx(db, async (tx) => {
    const updated = await tx
      .update(outboxEvents)
      .set({
        status: isLast ? 'dead' : 'pending',
        nextAttemptAt: sql`now() + ${options.delayMs} * interval '1 millisecond'`,
        lastError: describeError(error),
        claimedBy: null,
        claimedAt: null,
      })
      .where(stillMine(row, options.workerId))
      .returning({ id: outboxEvents.id })
    if (updated.length === 0) return 'lost'
    if (!isLast) return 'retry'
    await auditDead(tx, row.id)
    return 'dead'
  })
}

/** Gives claimed events back without counting the claim as an attempt. */
async function release(db: Db, rows: ClaimedRow[], workerId: string) {
  let released = 0
  for (const row of rows) {
    const updated = await db
      .update(outboxEvents)
      .set({
        status: 'pending',
        attempts: sql`${outboxEvents.attempts} - 1`,
        claimedBy: null,
        claimedAt: null,
      })
      .where(stillMine(row, workerId))
      .returning({ id: outboxEvents.id })
    released += updated.length
  }
  return released
}
