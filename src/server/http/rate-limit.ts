import 'server-only'

import { lte, sql } from 'drizzle-orm'
import { isIP } from 'node:net'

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

/** The bucket every request whose address cannot be read shares. */
export const UNKNOWN_ADDRESS = 'unknown'

/** The first four groups of an IPv6 address, written out in full. */
function ipv6Prefix64(address: string): string {
  const [head, tail] = address.split('::')
  const groups = (part: string | undefined) =>
    part ? part.split(':').filter((group) => group !== '') : []
  const left = groups(head)
  const right = tail === undefined ? [] : groups(tail)
  const full = [
    ...left,
    ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
    ...right,
  ]
  const prefix = full
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
  return `${prefix.join(':')}::/64`
}

/**
 * The address a budget per address counts against.
 *
 * Vercel documents `x-forwarded-for` as the public address of the
 * client, and overwrites whatever a client sent in it, to prevent
 * spoofing; `x-real-ip` is the same value. So this trusts what
 * clientAddress reads. Off that platform it is only as good as the
 * proxy in front.
 *
 * An IPv6 address counts by its first 64 bits, the block one home or
 * one device is usually given, so that moving to another address in
 * the same block does not start a new count. Anything that is not an
 * address, and no header at all, falls in one shared bucket.
 */
export function clientAddressKey(headers: Headers): string {
  const address = clientAddress(headers).replace(/%.*$/, '').toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (mapped && isIP(mapped[1]) === 4) return mapped[1]
  switch (isIP(address)) {
    case 4:
      return address
    case 6:
      return ipv6Prefix64(address)
    default:
      return UNKNOWN_ADDRESS
  }
}
