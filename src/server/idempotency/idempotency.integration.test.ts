import { eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { requestHash } from '~domain/idempotency/hash'
import type { IdempotentResponse } from '~domain/idempotency/outcome'
import {
  COMPLETE_TTL_MS,
  PENDING_GRACE_MS,
  PENDING_TTL_MS,
} from '~domain/idempotency/rules'
import { withTx, type Tx } from '~server/db/client'
import { idempotencyRecords } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  begin,
  complete,
  IdempotencyRecordLostError,
  InvalidIdempotencyKeyError,
  purgeExpired,
  runIdempotent,
  type IdempotentContext,
} from './store'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 10 })
  // A stand-in for transfers and orders, which arrive in a later version
  await t.db.execute(sql`
    CREATE TABLE fake_resources (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      amount text NOT NULL,
      status text NOT NULL DEFAULT 'processing'
    )
  `)
})

afterAll(() => t.close())

const body = { amount: '250.00', asset: 'USD' }
const hash = requestHash({ method: 'POST', path: '/fake', body })
const otherHash = requestHash({
  method: 'POST',
  path: '/fake',
  body: { ...body, amount: '251.00' },
})

const context = (
  overrides: Partial<IdempotentContext> = {}
): IdempotentContext => ({
  db: t.db,
  namespace: 'fake.create',
  principalId: 'cust_1',
  key: randomUUID(),
  requestHash: hash,
  isResourceClosed,
  ...overrides,
})

/** The hook a resource type provides: has this record ended badly? */
async function isResourceClosed(tx: Tx, type: string, id: string) {
  if (type !== 'fake') return false
  const { rows } = await tx.execute<{ status: string }>(
    sql`SELECT status FROM fake_resources WHERE id = ${id}::uuid`
  )
  return rows[0]?.status === 'failed' || rows[0]?.status === 'cancelled'
}

/** The unit of work: creates one resource and answers 201. */
const createResource =
  (calls: { count: number } = { count: 0 }) =>
  async (tx: Tx): Promise<IdempotentResponse> => {
    calls.count += 1
    const { rows } = await tx.execute<{ id: string }>(
      sql`INSERT INTO fake_resources (amount) VALUES (${body.amount}) RETURNING id`
    )
    return {
      status: 201,
      body: { id: rows[0].id, amount: body.amount, status: 'processing' },
      resourceType: 'fake',
      resourceId: rows[0].id,
    }
  }

const resourceCount = async () => {
  const { rows } = await t.db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM fake_resources`
  )
  return rows[0].n
}

const recordFor = async (key: string) => {
  const [row] = await t.db
    .select()
    .from(idempotencyRecords)
    .where(eq(idempotencyRecords.key, key))
  return row
}

describe('runIdempotent', () => {
  it('runs the work once and stores its response', async () => {
    const ctx = context()
    const calls = { count: 0 }
    const result = await runIdempotent(ctx, createResource(calls))

    expect(result.outcome).toBe('execute')
    expect(calls.count).toBe(1)
    if (result.outcome !== 'execute') return
    expect(await recordFor(ctx.key)).toMatchObject({
      namespace: 'fake.create',
      principalId: 'cust_1',
      requestHash: hash,
      status: 'complete',
      responseStatus: 201,
      responseBody: result.response.body,
      resourceType: 'fake',
      resourceId: result.response.resourceId,
    })
  })

  it('replays the stored response for the same key and request', async () => {
    const ctx = context()
    const calls = { count: 0 }
    const first = await runIdempotent(ctx, createResource(calls))
    const before = await resourceCount()

    const second = await runIdempotent(ctx, createResource(calls))
    const third = await runIdempotent(ctx, createResource(calls))

    expect(second.outcome).toBe('replay')
    expect(third.outcome).toBe('replay')
    expect(calls.count).toBe(1)
    expect(await resourceCount()).toBe(before)
    if (first.outcome !== 'execute' || second.outcome !== 'replay') return
    expect(second.response).toEqual(first.response)
  })

  it('runs the work once for 20 calls with the same key at once', async () => {
    const ctx = context()
    const calls = { count: 0 }
    const before = await resourceCount()

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        runIdempotent(ctx, createResource(calls))
      )
    )

    expect(calls.count).toBe(1)
    expect(await resourceCount()).toBe(before + 1)
    const outcomes = results.map((result) => result.outcome)
    expect(outcomes.filter((outcome) => outcome === 'execute')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === 'replay')).toHaveLength(19)
    // Every caller holds the same answer
    const responses = results.map((result) =>
      'response' in result ? result.response : undefined
    )
    expect(
      new Set(responses.map((response) => JSON.stringify(response))).size
    ).toBe(1)
    expect(responses[0]?.status).toBe(201)
  })

  it('reports a conflict for the same key with a different request', async () => {
    const ctx = context()
    const calls = { count: 0 }
    await runIdempotent(ctx, createResource(calls))

    const result = await runIdempotent(
      { ...ctx, requestHash: otherHash },
      createResource(calls)
    )

    expect(result).toEqual({
      outcome: 'conflict',
      code: 'IDEMPOTENCY_CONFLICT',
    })
    expect(calls.count).toBe(1)
    expect((await recordFor(ctx.key)).requestHash).toBe(hash)
  })

  it('keeps keys apart by principal and by namespace', async () => {
    const ctx = context()
    const calls = { count: 0 }
    const results = await Promise.all([
      runIdempotent(ctx, createResource(calls)),
      runIdempotent({ ...ctx, principalId: 'cust_2' }, createResource(calls)),
      runIdempotent({ ...ctx, namespace: 'fake.other' }, createResource(calls)),
    ])
    expect(results.map((result) => result.outcome)).toEqual([
      'execute',
      'execute',
      'execute',
    ])
    expect(calls.count).toBe(3)
  })

  it('reports in progress while the first request is still running', async () => {
    const ctx = context()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))
    const calls = { count: 0 }

    const first = runIdempotent(ctx, async (tx) => {
      started()
      await gate
      return createResource(calls)(tx)
    })
    await running

    const began = Date.now()
    const second = await runIdempotent(
      { ...ctx, waitMs: 200 },
      createResource(calls)
    )
    const waited = Date.now() - began

    expect(second).toEqual({
      outcome: 'in_progress',
      code: 'IDEMPOTENCY_IN_PROGRESS',
      retryAfterSeconds: 1,
    })
    // It waited for the first request, but only as long as it was told
    expect(waited).toBeGreaterThanOrEqual(180)
    expect(waited).toBeLessThan(3_000)
    expect(calls.count).toBe(0)

    release()
    expect((await first).outcome).toBe('execute')
    // The same key now replays
    expect((await runIdempotent(ctx, createResource(calls))).outcome).toBe(
      'replay'
    )
    expect(calls.count).toBe(1)
  })

  it('waits for a first request that finishes in time, then replays it', async () => {
    const ctx = context()
    const calls = { count: 0 }
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    const first = runIdempotent(ctx, async (tx) => {
      started()
      await new Promise((resolve) => setTimeout(resolve, 150))
      return createResource(calls)(tx)
    })
    await running
    const second = await runIdempotent(ctx, createResource(calls))

    expect(second.outcome).toBe('replay')
    expect((await first).outcome).toBe('execute')
    expect(calls.count).toBe(1)
  })

  it('leaves no record when the work fails, so a retry runs it', async () => {
    const ctx = context()
    const before = await resourceCount()
    await expect(
      runIdempotent(ctx, async (tx) => {
        await createResource()(tx)
        throw new Error('ledger refused')
      })
    ).rejects.toThrow('ledger refused')

    expect(await recordFor(ctx.key)).toBeUndefined()
    expect(await resourceCount()).toBe(before)

    const retry = await runIdempotent(ctx, createResource())
    expect(retry.outcome).toBe('execute')
  })

  it('lets a waiting request run when the first one fails', async () => {
    const ctx = context()
    const calls = { count: 0 }
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))

    const first = runIdempotent(ctx, async () => {
      started()
      await new Promise((resolve) => setTimeout(resolve, 100))
      throw new Error('first attempt crashed')
    })
    await running
    const second = runIdempotent(ctx, createResource(calls))

    await expect(first).rejects.toThrow('first attempt crashed')
    expect((await second).outcome).toBe('execute')
    expect(calls.count).toBe(1)
  })

  it('stores and replays an error response the work chose to return', async () => {
    const ctx = context()
    let calls = 0
    const rejected = async (): Promise<IdempotentResponse> => {
      calls += 1
      return { status: 422, body: { code: 'LIMIT_EXCEEDED' } }
    }
    const first = await runIdempotent(ctx, rejected)
    const second = await runIdempotent(ctx, rejected)

    expect(first).toEqual({
      outcome: 'execute',
      response: { status: 422, body: { code: 'LIMIT_EXCEEDED' } },
    })
    expect(second).toEqual({
      outcome: 'replay',
      response: { status: 422, body: { code: 'LIMIT_EXCEEDED' } },
    })
    expect(calls).toBe(1)
  })

  it.each(['failed', 'cancelled'])(
    'never replays a success for a resource that has since %s',
    async (status) => {
      const ctx = context()
      const calls = { count: 0 }
      const first = await runIdempotent(ctx, createResource(calls))
      if (first.outcome !== 'execute') throw new Error('expected execute')
      const resourceId = first.response.resourceId!

      // Still open: the stored success is replayed
      expect((await runIdempotent(ctx, createResource(calls))).outcome).toBe(
        'replay'
      )

      await t.db.execute(
        sql`UPDATE fake_resources SET status = ${status} WHERE id = ${resourceId}::uuid`
      )
      const after = await runIdempotent(ctx, createResource(calls))

      expect(after).toEqual({
        outcome: 'resource_closed',
        code: 'IDEMPOTENCY_RESOURCE_CLOSED',
        resourceType: 'fake',
        resourceId,
      })
      expect(calls.count).toBe(1)
      // And it stays that way on every later try
      expect((await runIdempotent(ctx, createResource(calls))).outcome).toBe(
        'resource_closed'
      )
    }
  )

  it('replays a resource that settled, which is not a closed state', async () => {
    const ctx = context()
    const first = await runIdempotent(ctx, createResource())
    if (first.outcome !== 'execute') throw new Error('expected execute')
    await t.db.execute(
      sql`UPDATE fake_resources SET status = 'settled' WHERE id = ${first.response.resourceId!}::uuid`
    )
    expect((await runIdempotent(ctx, createResource())).outcome).toBe('replay')
  })

  it('refuses a key that is not a version 4 or 7 UUID', async () => {
    for (const key of [
      '',
      'order-1042',
      '00000000-0000-0000-0000-000000000000',
    ]) {
      await expect(
        runIdempotent(context({ key }), createResource())
      ).rejects.toThrow(InvalidIdempotencyKeyError)
    }
  })

  it('frees a key after 24 hours, even for a different request', async () => {
    const ctx = context()
    const calls = { count: 0 }
    const start = new Date('2026-04-17T10:00:00.000Z')
    const at = (ms: number) => () => new Date(start.getTime() + ms)

    await runIdempotent({ ...ctx, now: at(0) }, createResource(calls))
    expect(
      (
        await runIdempotent(
          { ...ctx, now: at(COMPLETE_TTL_MS - 1) },
          createResource(calls)
        )
      ).outcome
    ).toBe('replay')
    expect(
      (
        await runIdempotent(
          { ...ctx, requestHash: otherHash, now: at(COMPLETE_TTL_MS - 1) },
          createResource(calls)
        )
      ).outcome
    ).toBe('conflict')

    const reused = await runIdempotent(
      { ...ctx, requestHash: otherHash, now: at(COMPLETE_TTL_MS) },
      createResource(calls)
    )

    expect(reused.outcome).toBe('execute')
    expect(calls.count).toBe(2)
    const record = await recordFor(ctx.key)
    expect(record.requestHash).toBe(otherHash)
    expect(record.expiresAt).toEqual(at(COMPLETE_TTL_MS * 2)())
  })
})

describe('begin and complete, in separate transactions', () => {
  // A caller whose work cannot fit one transaction commits the pending
  // record first. Others then see it.
  const input = () => ({
    namespace: 'fake.two_phase',
    principalId: 'cust_1',
    key: randomUUID(),
    requestHash: hash,
    now: new Date('2026-04-17T10:00:00.000Z'),
  })
  const later = (from: Date, ms: number) => new Date(from.getTime() + ms)

  it('answers in progress, with the time left, while a record is pending', async () => {
    const first = input()
    const started = await withTx(t.db, (tx) => begin(tx, first))
    expect(started.type).toBe('execute')

    const second = await withTx(t.db, (tx) =>
      begin(tx, { ...first, now: later(first.now, 10_000) })
    )
    expect(second).toEqual({ type: 'in_progress', retryAfterSeconds: 80 })

    const different = await withTx(t.db, (tx) =>
      begin(tx, { ...first, requestHash: otherHash })
    )
    expect(different).toEqual({ type: 'conflict' })
  })

  it('replays once the first caller completed', async () => {
    const first = input()
    const started = await withTx(t.db, (tx) => begin(tx, first))
    if (started.type !== 'execute') throw new Error('expected execute')
    await complete(t.db, started.record, { status: 200, body: { ok: true } })

    const second = await withTx(t.db, (tx) => begin(tx, first))
    expect(second.type).toBe('replay')
    if (second.type !== 'replay') return
    expect(second.record).toMatchObject({
      status: 'complete',
      responseStatus: 200,
      responseBody: { ok: true },
    })
  })

  it('lets one request take over a pending record that was abandoned', async () => {
    const first = input()
    const started = await withTx(t.db, (tx) => begin(tx, first))
    if (started.type !== 'execute') throw new Error('expected execute')

    const justBefore = later(first.now, PENDING_TTL_MS + PENDING_GRACE_MS - 1)
    expect(
      (await withTx(t.db, (tx) => begin(tx, { ...first, now: justBefore })))
        .type
    ).toBe('in_progress')

    // Eight requests arrive after the grace period: one takes the key
    const after = later(first.now, PENDING_TTL_MS + PENDING_GRACE_MS)
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        withTx(t.db, (tx) => begin(tx, { ...first, now: after }))
      )
    )
    const types = results.map((result) => result.type)
    expect(types.filter((type) => type === 'execute')).toHaveLength(1)
    expect(types.filter((type) => type === 'in_progress')).toHaveLength(7)

    // The first caller, slow rather than dead, can no longer complete:
    // its record is gone, and the key belongs to the request that took it
    await expect(
      complete(t.db, started.record, { status: 200, body: null })
    ).rejects.toThrow(IdempotencyRecordLostError)
    const taker = results.find((result) => result.type === 'execute')
    if (taker?.type !== 'execute') throw new Error('expected execute')
    expect(taker.record.id).not.toBe(started.record.id)
    await complete(t.db, taker.record, { status: 201, body: { by: 'taker' } })
    const final = await withTx(t.db, (tx) =>
      begin(tx, { ...first, now: after })
    )
    expect(final.type === 'replay' && final.record.responseBody).toEqual({
      by: 'taker',
    })
  })

  it('refuses to complete a record twice', async () => {
    const started = await withTx(t.db, (tx) => begin(tx, input()))
    if (started.type !== 'execute') throw new Error('expected execute')
    await complete(t.db, started.record, { status: 200, body: null })
    await expect(
      complete(t.db, started.record, { status: 500, body: null })
    ).rejects.toThrow(IdempotencyRecordLostError)
  })

  it('keeps the transaction usable after it timed out waiting for the key', async () => {
    const first = input()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let holding!: () => void
    const held = new Promise<void>((resolve) => (holding = resolve))
    const holder = withTx(t.db, async (tx) => {
      await begin(tx, first)
      holding()
      await gate
    })
    await held

    const outcome = await withTx(t.db, async (tx) => {
      const result = await begin(tx, { ...first, waitMs: 100 })
      // A lock timeout inside a transaction normally poisons it. This
      // one is still alive, and its lock_timeout is back to the default.
      const { rows } = await tx.execute<{ timeout: string }>(
        sql`SELECT current_setting('lock_timeout') AS timeout`
      )
      return { result, timeout: rows[0].timeout }
    })

    expect(outcome.result).toEqual({
      type: 'in_progress',
      retryAfterSeconds: 1,
    })
    expect(outcome.timeout).toBe('0')
    release()
    await holder
  })

  it('puts the lock timeout back after a begin that did not have to wait', async () => {
    const timeout = await withTx(t.db, async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '7s'`)
      await begin(tx, input())
      const { rows } = await tx.execute<{ timeout: string }>(
        sql`SELECT current_setting('lock_timeout') AS timeout`
      )
      return rows[0].timeout
    })
    expect(timeout).toBe('7s')
  })
})

describe('purgeExpired', () => {
  it('deletes records whose key is free again and keeps the rest', async () => {
    const own = await createTestDb()
    try {
      const start = new Date('2026-04-17T10:00:00.000Z')
      const at = (ms: number) => new Date(start.getTime() + ms)
      const base = { namespace: 'fake.purge', principalId: 'cust_1' }
      const seed = async (label: string, now: Date, finish: boolean) => {
        const key = randomUUID()
        const started = await withTx(own.db, (tx) =>
          begin(tx, { ...base, key, requestHash: hash, now })
        )
        if (started.type !== 'execute') throw new Error('expected execute')
        if (finish) {
          await complete(
            own.db,
            started.record,
            { status: 200, body: label },
            now
          )
        }
        return key
      }

      // The purge runs 25 hours after `start`
      const purgeAt = at(25 * 60 * 60_000)
      const oldComplete = await seed('old', start, true)
      const freshComplete = await seed('fresh', at(2 * 60 * 60_000), true)
      const abandoned = await seed('abandoned', start, false)
      const inFlight = await seed(
        'in flight',
        new Date(purgeAt.getTime() - 30_000),
        false
      )
      const inGrace = await seed(
        'in grace',
        new Date(purgeAt.getTime() - PENDING_TTL_MS - 5_000),
        false
      )

      expect(await purgeExpired(own.db, { now: purgeAt, batchSize: 1 })).toBe(2)

      const left = await own.db
        .select({ key: idempotencyRecords.key })
        .from(idempotencyRecords)
      expect(left.map((row) => row.key).sort()).toEqual(
        [freshComplete, inFlight, inGrace].sort()
      )
      expect(left.map((row) => row.key)).not.toContain(oldComplete)
      expect(left.map((row) => row.key)).not.toContain(abandoned)
      expect(await purgeExpired(own.db, { now: purgeAt })).toBe(0)
    } finally {
      await own.close()
    }
  })
})

describe('idempotency_records in the database', () => {
  it('allows one record per namespace, principal and key', async () => {
    const key = randomUUID()
    const row = {
      namespace: 'fake.raw',
      principalId: 'cust_1',
      key,
      requestHash: hash,
      expiresAt: new Date(),
    }
    await t.db.insert(idempotencyRecords).values(row)
    const error = await pgError(t.db.insert(idempotencyRecords).values(row))
    expect(error.code).toBe('23505')
    expect(error.constraint).toBe('idempotency_records_scope_key')
  })

  it('refuses a complete record without a response, and the reverse', async () => {
    const row = {
      namespace: 'fake.raw',
      principalId: 'cust_1',
      requestHash: hash,
      expiresAt: new Date(),
    }
    const noResponse = await pgError(
      t.db
        .insert(idempotencyRecords)
        .values({ ...row, key: randomUUID(), status: 'complete' })
    )
    expect(noResponse.constraint).toBe('idempotency_records_response_check')

    const early = await pgError(
      t.db
        .insert(idempotencyRecords)
        .values({ ...row, key: randomUUID(), responseStatus: 200 })
    )
    expect(early.constraint).toBe('idempotency_records_response_check')
  })
})
