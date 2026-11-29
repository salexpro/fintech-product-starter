import 'server-only'

import { lte, sql } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { rateLimitBuckets } from '~server/db/schema'

export interface RateLimitRule {
  /** Requests allowed in one window. */
  limit: number
  windowSeconds: number
}

export interface RateLimitResult {
  allowed: boolean
  limit: number
  /** Requests left in this window. */
  remaining: number
  /** Seconds until the window ends and the count starts again. */
  retryAfterSeconds: number
}

/** The start of the fixed window `now` falls in. */
export function windowStart(now: Date, windowSeconds: number): Date {
  const size = windowSeconds * 1000
  return new Date(Math.floor(now.getTime() / size) * size)
}

/**
 * Counts one request against a bucket and says whether it is within the
 * limit.
 *
 * Windows are fixed and aligned to the clock, so every instance of the
 * app agrees on them. The count is one statement: an upsert that adds
 * one within the current window and starts again from one in a new
 * window. Concurrent requests queue on the row and none is lost.
 */
export async function hitRateLimit(
  db: Executor,
  input: { key: string; rule: RateLimitRule; now?: Date }
): Promise<RateLimitResult> {
  const { key, rule } = input
  const now = input.now ?? new Date()
  const start = windowStart(now, rule.windowSeconds)
  const end = new Date(start.getTime() + rule.windowSeconds * 1000)

  const [bucket] = await db
    .insert(rateLimitBuckets)
    .values({ key, windowStart: start, count: 1, expiresAt: end })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: sql`case when ${rateLimitBuckets.windowStart} = excluded.window_start then ${rateLimitBuckets.count} + 1 else 1 end`,
        windowStart: sql`excluded.window_start`,
        expiresAt: sql`excluded.expires_at`,
      },
    })
    .returning({ count: rateLimitBuckets.count })

  return {
    allowed: bucket.count <= rule.limit,
    limit: rule.limit,
    remaining: Math.max(0, rule.limit - bucket.count),
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((end.getTime() - now.getTime()) / 1000)
    ),
  }
}

/** Deletes buckets whose window has ended. Run it from a scheduled job. */
export async function purgeRateLimitBuckets(
  db: Executor,
  now: Date = new Date()
): Promise<number> {
  const result = await db
    .delete(rateLimitBuckets)
    .where(lte(rateLimitBuckets.expiresAt, now))
  return result.rowCount ?? 0
}

/**
 * The address a request came from, for limits on routes without a
 * session. It trusts the first entry of `x-forwarded-for`, which is
 * right behind a proxy that sets the header itself, as Vercel does.
 * Without such a proxy a client can send any value, so put one in
 * front or limit by session only.
 */
export function clientAddress(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown'
}
