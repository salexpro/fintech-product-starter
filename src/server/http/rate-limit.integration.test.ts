import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rateLimitBuckets } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  clientAddress,
  hitRateLimit,
  purgeRateLimitBuckets,
  windowStart,
} from './rate-limit'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

const rule = { limit: 3, windowSeconds: 60 }
const at = (seconds: number) => new Date(Date.UTC(2026, 5, 1, 10, 0, seconds))

describe('windowStart', () => {
  it('aligns windows to the clock', () => {
    expect(windowStart(at(0), 60)).toEqual(at(0))
    expect(windowStart(at(59), 60)).toEqual(at(0))
    expect(windowStart(at(60), 60)).toEqual(at(60))
    expect(windowStart(at(601), 600)).toEqual(at(600))
  })
})

describe('hitRateLimit', () => {
  it('allows requests up to the limit and refuses the next', async () => {
    const key = 'limit:allows'
    const results = []
    for (let i = 0; i < 4; i += 1) {
      results.push(await hitRateLimit(t.db, { key, rule, now: at(i) }))
    }
    expect(results.map((result) => result.allowed)).toEqual([
      true,
      true,
      true,
      false,
    ])
    expect(results.map((result) => result.remaining)).toEqual([2, 1, 0, 0])
  })

  it('says how long until the window ends', async () => {
    const result = await hitRateLimit(t.db, {
      key: 'limit:retry',
      rule,
      now: at(45),
    })
    expect(result.retryAfterSeconds).toBe(15)
  })

  it('starts counting again in the next window', async () => {
    const key = 'limit:next-window'
    for (let i = 0; i < 4; i += 1) {
      await hitRateLimit(t.db, { key, rule, now: at(i) })
    }
    expect((await hitRateLimit(t.db, { key, rule, now: at(59) })).allowed).toBe(
      false
    )
    expect(await hitRateLimit(t.db, { key, rule, now: at(60) })).toMatchObject({
      allowed: true,
      remaining: 2,
    })
  })

  it('keeps one row per key', async () => {
    const key = 'limit:one-row'
    for (const seconds of [0, 30, 61, 200]) {
      await hitRateLimit(t.db, { key, rule, now: at(seconds) })
    }
    const rows = await t.db
      .select()
      .from(rateLimitBuckets)
      .where(eq(rateLimitBuckets.key, key))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      count: 1,
      windowStart: at(180),
      expiresAt: at(240),
    })
  })

  it('counts every one of many concurrent requests', async () => {
    const key = 'limit:concurrent'
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        hitRateLimit(t.db, {
          key,
          rule: { limit: 10, windowSeconds: 60 },
          now: at(5),
        })
      )
    )
    expect(results.filter((result) => result.allowed)).toHaveLength(10)
    const [row] = await t.db
      .select()
      .from(rateLimitBuckets)
      .where(eq(rateLimitBuckets.key, key))
    expect(row.count).toBe(25)
  })

  it('keeps callers apart', async () => {
    for (let i = 0; i < 4; i += 1) {
      await hitRateLimit(t.db, { key: 'limit:user:a', rule, now: at(i) })
    }
    expect(
      (await hitRateLimit(t.db, { key: 'limit:user:b', rule, now: at(5) }))
        .allowed
    ).toBe(true)
  })
})

describe('purgeRateLimitBuckets', () => {
  it('deletes buckets whose window has ended', async () => {
    await hitRateLimit(t.db, { key: 'purge:old', rule, now: at(0) })
    await hitRateLimit(t.db, { key: 'purge:live', rule, now: at(100) })

    expect(await purgeRateLimitBuckets(t.db, at(110))).toBeGreaterThanOrEqual(1)

    const keys = (await t.db.select().from(rateLimitBuckets)).map(
      (row) => row.key
    )
    expect(keys).not.toContain('purge:old')
    expect(keys).toContain('purge:live')
  })
})

describe('rate_limit_buckets in the database', () => {
  it('rejects a count below one and a window that does not end', async () => {
    const insert = (count: number, minutes: number) =>
      pgError(
        t.db.insert(rateLimitBuckets).values({
          key: `bad:${count}:${minutes}`,
          count,
          windowStart: at(0),
          expiresAt: new Date(at(0).getTime() + minutes * 60_000),
        })
      )
    expect((await insert(0, 1)).constraint).toBe(
      'rate_limit_buckets_count_check'
    )
    expect((await insert(1, 0)).constraint).toBe(
      'rate_limit_buckets_window_check'
    )
  })
})

describe('clientAddress', () => {
  it('takes the first address of x-forwarded-for', () => {
    expect(
      clientAddress(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))
    ).toBe('203.0.113.7')
  })

  it('falls back to x-real-ip, then to one shared bucket', () => {
    expect(clientAddress(new Headers({ 'x-real-ip': '203.0.113.9' }))).toBe(
      '203.0.113.9'
    )
    expect(clientAddress(new Headers())).toBe('unknown')
  })
})
