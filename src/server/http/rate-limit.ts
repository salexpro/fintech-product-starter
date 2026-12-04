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

/**
 * The eight 16-bit groups of an IPv6 address, or null. An IPv4 tail,
 * as in 64:ff9b::192.0.2.1, is the last two groups.
 */
function ipv6Groups(address: string): number[] | null {
  let text = address
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number)
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parts = (half: string | undefined) => (half ? half.split(':') : [])
  const left = parts(halves[0])
  const right = parts(halves[1])
  const missing = 8 - left.length - right.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right].map(
    (group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : -1)
  )
  return groups.every((group) => group >= 0) ? groups : null
}

/**
 * The address a budget per address counts against.
 *
 * Vercel documents `x-forwarded-for` as the public address of the
 * client, and overwrites whatever a client sent in it, to prevent
 * spoofing; `x-real-ip` is the same value. So this trusts what
 * clientAddress reads. Off that platform it is only as good as the
 * proxy in front. With a CDN or another proxy in front of the
 * platform, the platform sees that proxy as the client, and every
 * visitor behind it shares the proxy's few addresses.
 *
 * An IPv6 address counts by its first 64 bits, the block one home or
 * one device is usually given, so that moving to another address in
 * the same block does not start a new count. Anything that is not an
 * address, and no header at all, falls in one shared bucket.
 */
export function clientAddressKey(headers: Headers): string {
  let address = clientAddress(headers).trim().toLowerCase()
  // [2001:db8::1]:443 and 203.0.113.7:4711, as some proxies write them
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address)
  if (bracketed) address = bracketed[1]
  const withPort = /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(address)
  if (withPort) address = withPort[1]
  address = address.replace(/%.*$/, '')

  switch (isIP(address)) {
    case 4:
      return address
    case 6: {
      const groups = ipv6Groups(address)
      if (!groups) return UNKNOWN_ADDRESS
      // An IPv4 address written as IPv6, ::ffff:203.0.113.7 or
      // ::ffff:cb00:7107, is that IPv4 address
      if (
        groups.slice(0, 5).every((group) => group === 0) &&
        groups[5] === 0xffff
      ) {
        return [
          groups[6] >> 8,
          groups[6] & 0xff,
          groups[7] >> 8,
          groups[7] & 0xff,
        ].join('.')
      }
      return `${groups
        .slice(0, 4)
        .map((group) => group.toString(16))
        .join(':')}::/64`
    }
    default:
      return UNKNOWN_ADDRESS
  }
}
