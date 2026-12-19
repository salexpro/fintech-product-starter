import 'server-only'

import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto'

import { eq, sql } from 'drizzle-orm'

import {
  apiKeyStateOf,
  parseApiKey,
  type ApiKeyScope,
} from '~domain/integrations/api-keys'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { Executor } from '~server/db/client'
import { apiKeys, apiKeyUses } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'

/**
 * The secret of an API key: made here, shown once, kept as a hash.
 *
 * The secret is 32 random bytes, so a plain SHA-256 is enough to keep
 * it: there is nothing to guess, and a slow hash would only slow down
 * every request (ADR 0014). A key is found by its prefix, which is not
 * secret, and its hash is compared in constant time.
 */
const PREFIX_LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** A new key: the prefix to keep and show, and the text to show once. */
export function newApiKey(): { prefix: string; secret: string; text: string } {
  const id = Array.from(
    { length: 12 },
    () => PREFIX_LETTERS[randomInt(PREFIX_LETTERS.length)]
  ).join('')
  const prefix = `ak_${id}`
  const secret = randomBytes(32).toString('base64url')
  return { prefix, secret, text: `${prefix}_${secret}` }
}

/** What is kept of a secret. */
export function hashApiKeySecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** Compared whole, in the same time whatever they hold. */
function sameHash(given: string, kept: string): boolean {
  return timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(kept, 'hex'))
}

/**
 * Compared against when no key has the prefix, so an unknown prefix
 * takes as long as a known one with a wrong secret.
 */
const NO_KEY = hashApiKeySecret('no key has this prefix')

/** A key that opened a request. */
export interface ApiKeyCaller {
  id: string
  prefix: string
  scopes: ApiKeyScope[]
}

/** Every refusal of a key reads the same, so it tells a caller nothing. */
export function apiKeyRefused(): ApiProblem {
  return new ApiProblem({
    status: 401,
    code: API_ERROR_CODES.unauthenticated,
    detail:
      'Send a working API key as a bearer token. A key that is unknown, revoked or expired does not work.',
  })
}

/** The bearer token of a request, or null. */
function bearerOf(headers: Headers): string | null {
  const match = /^Bearer ([^\s]+)$/.exec(headers.get('authorization') ?? '')
  return match ? match[1] : null
}

/** How often the time a key was last used is written, at most. */
const LAST_USED_EVERY_MS = 60_000

/**
 * The key a request was sent with, or a 401. Only the Authorization
 * header is read: a cookie, a session or a key in the URL opens
 * nothing here.
 *
 * A key works with its secret, and, until the overlap of a rotation
 * ends, with the secret before it. Both are compared every time.
 */
export async function authenticateApiKey(
  db: Executor,
  headers: Headers,
  now: Date
): Promise<ApiKeyCaller> {
  const parsed = parseApiKey(bearerOf(headers) ?? '')
  if (!parsed) throw apiKeyRefused()

  const [row] = await db
    .select({
      id: apiKeys.id,
      prefix: apiKeys.prefix,
      secretHash: apiKeys.secretHash,
      previousSecretHash: apiKeys.previousSecretHash,
      previousValidUntil: apiKeys.previousValidUntil,
      scopes: apiKeys.scopes,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      lastUsedAt: apiKeyUses.lastUsedAt,
    })
    .from(apiKeys)
    .leftJoin(apiKeyUses, eq(apiKeyUses.keyId, apiKeys.id))
    .where(eq(apiKeys.prefix, parsed.prefix))

  const given = hashApiKeySecret(parsed.secret)
  const current = sameHash(given, row?.secretHash ?? NO_KEY)
  const previousOpen =
    row?.previousValidUntil != null &&
    row.previousValidUntil.getTime() > now.getTime()
  const previous = sameHash(given, row?.previousSecretHash ?? NO_KEY)
  if (!row || !(current || (previous && previousOpen))) throw apiKeyRefused()
  if (apiKeyStateOf(row, now) !== 'active') throw apiKeyRefused()

  if (
    !row.lastUsedAt ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_EVERY_MS
  ) {
    await db
      .insert(apiKeyUses)
      .values({ keyId: row.id, lastUsedAt: now })
      .onConflictDoUpdate({
        target: apiKeyUses.keyId,
        set: { lastUsedAt: now },
        // Two requests at once write it once
        setWhere: sql`${apiKeyUses.lastUsedAt} < ${now.toISOString()}::timestamptz`,
      })
  }
  return { id: row.id, prefix: row.prefix, scopes: row.scopes }
}
