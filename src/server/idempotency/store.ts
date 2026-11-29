import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import { parseIdempotencyKey } from '~domain/idempotency/key'
import {
  IDEMPOTENCY_ERROR_CODES,
  type IdempotentOutcome,
  type IdempotentResponse,
} from '~domain/idempotency/outcome'
import {
  completeExpiry,
  decide,
  DEFAULT_RETRY_AFTER_SECONDS,
  PENDING_GRACE_MS,
  pendingExpiry,
} from '~domain/idempotency/rules'
import { withTx, type Db, type Executor, type Tx } from '~server/db/client'
import { idempotencyRecords } from '~server/db/schema'

export type IdempotencyRecord = typeof idempotencyRecords.$inferSelect

export class InvalidIdempotencyKeyError extends Error {
  override name = 'InvalidIdempotencyKeyError'

  constructor() {
    super('An idempotency key must be a version 4 or version 7 UUID')
  }
}

/** The record was replaced while its work was still running. */
export class IdempotencyRecordLostError extends Error {
  override name = 'IdempotencyRecordLostError'

  constructor() {
    super('The idempotency record is no longer pending for this request')
  }
}

export interface BeginInput {
  /** The operation, such as transfers.create. Keys do not cross it. */
  namespace: string
  /** Who is asking. Keys do not cross principals either. */
  principalId: string
  key: string
  requestHash: string
  now?: Date
  /**
   * How long to wait for another request that holds the key before
   * answering `in_progress`. Defaults to five seconds.
   */
  waitMs?: number
}

export type BeginResult =
  /** This request owns the key: run the work, then call complete. */
  | { type: 'execute'; record: IdempotencyRecord }
  /** The work already ran: `record` holds the response. */
  | { type: 'replay'; record: IdempotencyRecord }
  | { type: 'conflict' }
  | { type: 'in_progress'; retryAfterSeconds: number }

const DEFAULT_WAIT_MS = 5_000

// SQLSTATE lock_not_available: the wait hit lock_timeout
const LOCK_NOT_AVAILABLE = '55P03'

function isLockTimeout(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return true
  }
  return false
}

const scope = (input: Pick<BeginInput, 'namespace' | 'principalId' | 'key'>) =>
  and(
    eq(idempotencyRecords.namespace, input.namespace),
    eq(idempotencyRecords.principalId, input.principalId),
    eq(idempotencyRecords.key, input.key)
  )

/**
 * Decides who runs a request: this caller, or one that got there first.
 *
 * It inserts a pending record with ON CONFLICT DO NOTHING. If the insert
 * lands, this request is the executor. If not, it locks the existing row
 * and applies the rules in src/domain/idempotency: replay, conflict, in
 * progress, or take over a record that has expired.
 *
 * When two requests with the same key arrive together, the second one's
 * insert waits for the first one's transaction. It then either sees the
 * finished record and replays it, or, if the first rolled back, inserts
 * its own and runs. Exactly one of them executes. The wait is capped by
 * `waitMs`, after which the answer is `in_progress`.
 *
 * It runs in a savepoint, so the caller's transaction stays usable
 * whatever the answer.
 */
export async function begin(tx: Tx, input: BeginInput): Promise<BeginResult> {
  const key = parseIdempotencyKey(input.key)
  if (!key) throw new InvalidIdempotencyKeyError()
  const now = input.now ?? new Date()
  const wait = `${Math.max(1, Math.floor(input.waitMs ?? DEFAULT_WAIT_MS))}ms`
  const target = { ...input, key }
  const pending = {
    namespace: input.namespace,
    principalId: input.principalId,
    key,
    requestHash: input.requestHash,
    status: 'pending' as const,
    createdAt: now,
    expiresAt: pendingExpiry(now),
  }

  try {
    return await tx.transaction(async (savepoint) => {
      // Cap lock waits for the statements below, then put the caller's
      // setting back. set_config(..., true) lasts until the transaction
      // ends, so it has to be undone by hand on the success path. On
      // failure the savepoint rollback undoes it.
      const { rows } = await savepoint.execute<{ previous: string }>(sql`
        WITH before AS MATERIALIZED (
          SELECT current_setting('lock_timeout') AS previous
        )
        SELECT previous, set_config('lock_timeout', ${wait}, true)
          FROM before
      `)
      const restore = () =>
        savepoint.execute(
          sql`SELECT set_config('lock_timeout', ${rows[0].previous}, true)`
        )

      // Two tries: the record found on the first can be purged before it
      // is locked, in which case the insert is simply tried again.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const [inserted] = await savepoint
          .insert(idempotencyRecords)
          .values(pending)
          .onConflictDoNothing()
          .returning()
        if (inserted) {
          await restore()
          return { type: 'execute', record: inserted } as const
        }

        const [existing] = await savepoint
          .select()
          .from(idempotencyRecords)
          .where(scope(target))
          .for('update')
        if (!existing) continue

        const decision = decide(existing, input.requestHash, now)
        await restore()

        switch (decision.type) {
          case 'conflict':
            return { type: 'conflict' } as const
          case 'in_progress':
            return {
              type: 'in_progress',
              retryAfterSeconds: decision.retryAfterSeconds,
            } as const
          case 'replay':
            return { type: 'replay', record: existing } as const
          case 'execute': {
            // The old record has expired: this request takes the key
            // over. The record is deleted and made anew, so it gets a
            // new id, and whoever still holds the old one can no longer
            // complete it.
            await savepoint
              .delete(idempotencyRecords)
              .where(eq(idempotencyRecords.id, existing.id))
            const [replaced] = await savepoint
              .insert(idempotencyRecords)
              .values(pending)
              .returning()
            return { type: 'execute', record: replaced } as const
          }
        }
      }
      throw new Error('Could not insert or find the idempotency record')
    })
  } catch (error) {
    if (!isLockTimeout(error)) throw error
    // Another transaction holds the key and has not finished in time
    return {
      type: 'in_progress',
      retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
    }
  }
}

/**
 * Stores the response for replays and marks the record complete. Call it
 * in the transaction that did the work, so the response is saved if and
 * only if the work was.
 *
 * @throws IdempotencyRecordLostError when the record is not pending any
 * more. That means the work outlived its record and another request took
 * the key, so this transaction must roll back.
 */
export async function complete(
  db: Executor,
  record: Pick<IdempotencyRecord, 'id'>,
  response: IdempotentResponse,
  now: Date = new Date()
): Promise<IdempotencyRecord> {
  const [updated] = await db
    .update(idempotencyRecords)
    .set({
      status: 'complete',
      responseStatus: response.status,
      responseBody: response.body,
      resourceType: response.resourceType ?? null,
      resourceId: response.resourceId ?? null,
      expiresAt: completeExpiry(now),
    })
    .where(
      and(
        eq(idempotencyRecords.id, record.id),
        eq(idempotencyRecords.status, 'pending')
      )
    )
    .returning()
  if (!updated) throw new IdempotencyRecordLostError()
  return updated
}

/**
 * Deletes records whose key is free again: complete ones past their 24
 * hours, and pending ones past their expiry and grace period. Returns
 * how many went. Run it from a scheduled job.
 */
export async function purgeExpired(
  db: Executor,
  options: { now?: Date; batchSize?: number } = {}
): Promise<number> {
  const now = options.now ?? new Date()
  const pendingCutoff = new Date(now.getTime() - PENDING_GRACE_MS)
  const batchSize = options.batchSize ?? 1_000
  let purged = 0

  for (;;) {
    // SKIP LOCKED: a record some request is looking at right now waits
    // for the next run
    const result = await db.execute(sql`
      DELETE FROM idempotency_records
       WHERE id IN (
               SELECT id
                 FROM idempotency_records
                WHERE (status = 'complete' AND expires_at <= ${now})
                   OR (status = 'pending' AND expires_at <= ${pendingCutoff})
                ORDER BY expires_at
                LIMIT ${batchSize}
                  FOR UPDATE SKIP LOCKED
             )
    `)
    const count = result.rowCount ?? 0
    purged += count
    if (count < batchSize) return purged
  }
}

export interface IdempotentContext {
  db: Db
  namespace: string
  principalId: string
  /** The client's key, as sent. Validated here. */
  key: string
  /** From requestHash() in the domain. */
  requestHash: string
  /**
   * Whether the resource a stored response points at has ended in a
   * failed or cancelled state. Each resource type plugs its own check in
   * here. Without it, replays are returned as stored.
   */
  isResourceClosed?: (
    tx: Tx,
    resourceType: string,
    resourceId: string
  ) => Promise<boolean>
  waitMs?: number
  now?: () => Date
}

const responseOf = (record: IdempotencyRecord): IdempotentResponse => ({
  status: record.responseStatus ?? 200,
  body: record.responseBody ?? null,
  ...(record.resourceType ? { resourceType: record.resourceType } : {}),
  ...(record.resourceId ? { resourceId: record.resourceId } : {}),
})

/**
 * Runs a unit of work at most once per idempotency key.
 *
 * Everything happens in one transaction: claiming the key, the work and
 * storing its response. So the response exists exactly when the work's
 * writes do, and work that throws leaves no record behind, which lets
 * the client try again with the same key.
 *
 * - First request: runs `work`, stores what it returns (`execute`).
 * - Same key and request again: returns the stored response (`replay`).
 * - Same key, different request: `conflict`.
 * - Same key while the first is still running: waits up to `waitMs`,
 *   then `in_progress` with a retry-after hint.
 * - A stored response whose resource has since failed or been cancelled:
 *   `resource_closed`, never the old success.
 *
 * `work` must do all its writes through the `tx` it is given.
 */
export async function runIdempotent(
  context: IdempotentContext,
  work: (tx: Tx) => Promise<IdempotentResponse>
): Promise<IdempotentOutcome> {
  if (!parseIdempotencyKey(context.key)) throw new InvalidIdempotencyKeyError()
  const now = context.now?.() ?? new Date()

  return withTx(context.db, async (tx): Promise<IdempotentOutcome> => {
    const started = await begin(tx, {
      namespace: context.namespace,
      principalId: context.principalId,
      key: context.key,
      requestHash: context.requestHash,
      waitMs: context.waitMs,
      now,
    })

    switch (started.type) {
      case 'conflict':
        return { outcome: 'conflict', code: IDEMPOTENCY_ERROR_CODES.conflict }

      case 'in_progress':
        return {
          outcome: 'in_progress',
          code: IDEMPOTENCY_ERROR_CODES.in_progress,
          retryAfterSeconds: started.retryAfterSeconds,
        }

      case 'replay': {
        const { resourceType, resourceId } = started.record
        if (
          resourceType &&
          resourceId &&
          (await context.isResourceClosed?.(tx, resourceType, resourceId))
        ) {
          return {
            outcome: 'resource_closed',
            code: IDEMPOTENCY_ERROR_CODES.resource_closed,
            resourceType,
            resourceId,
          }
        }
        return { outcome: 'replay', response: responseOf(started.record) }
      }

      case 'execute': {
        const response = await work(tx)
        await complete(tx, started.record, response, now)
        return { outcome: 'execute', response }
      }
    }
  })
}
