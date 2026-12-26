/**
 * API keys: how another system of the same business reads the partner
 * API. This is the policy as pure data: what a key may read, when it
 * stops working, and how its text is put together. The secret is made
 * and checked in src/server/integrations/api-keys.ts.
 */

/** What a key may read. A partner route names the one it needs. */
export const API_KEY_SCOPES = ['transfers:read', 'events:read'] as const
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number]

export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
  'transfers:read': 'Read transfers',
  'events:read': 'Read events',
}

/** Where a key stands. Only an active one opens anything. */
export const API_KEY_STATES = ['active', 'expired', 'revoked'] as const
export type ApiKeyState = (typeof API_KEY_STATES)[number]

/** The part of a key the rules look at. */
export interface ApiKeyFacts {
  expiresAt: Date | null
  revokedAt: Date | null
}

export function apiKeyStateOf(key: ApiKeyFacts, now: Date): ApiKeyState {
  if (key.revokedAt !== null) return 'revoked'
  if (key.expiresAt !== null && key.expiresAt.getTime() <= now.getTime()) {
    return 'expired'
  }
  return 'active'
}

/**
 * How long the old secret goes on working after a rotation, of a key
 * or of a webhook endpoint. `none` is for a secret that has leaked.
 */
export const API_KEY_OVERLAPS = ['none', '1h', '24h'] as const
export type SecretOverlap = (typeof API_KEY_OVERLAPS)[number]

export const SECRET_OVERLAP_LABELS: Record<SecretOverlap, string> = {
  none: 'Stop the old secret now',
  '1h': 'Keep it for 1 hour',
  '24h': 'Keep it for 24 hours',
}

const HOUR_MS = 60 * 60_000
const OVERLAP_MS: Record<SecretOverlap, number> = {
  none: 0,
  '1h': HOUR_MS,
  '24h': 24 * HOUR_MS,
}

/** When the old secret stops, or null when it stops at once. */
export function overlapEnd(overlap: SecretOverlap, now: Date): Date | null {
  return overlap === 'none'
    ? null
    : new Date(now.getTime() + OVERLAP_MS[overlap])
}

/** The lives a new key can be given, in days. Null never expires. */
export const API_KEY_LIFETIMES = [30, 90, 365] as const
export type ApiKeyLifetime = (typeof API_KEY_LIFETIMES)[number]

export function apiKeyExpiryFrom(
  days: ApiKeyLifetime | null,
  now: Date
): Date | null {
  return days === null ? null : new Date(now.getTime() + days * 24 * HOUR_MS)
}

/** The longest name a key can have. */
export const API_KEY_NAME_MAX = 60

/**
 * What a key looks like: `ak_`, twelve letters and digits, `_`, and 43
 * characters of secret. Everything up to the second `_` is the prefix.
 * It names the key, it is shown in the console, and it opens nothing.
 * The fixed start lets a secret scanner know one when it sees it.
 */
const API_KEY_PATTERN = /^(ak_[a-z0-9]{12})_([A-Za-z0-9_-]{43})$/

/** The prefix and the secret of a key's text, or null for anything else. */
export function splitKeyText(
  text: string
): { prefix: string; secret: string } | null {
  // `$` alone would let one line break through at the end
  if (text.includes('\n')) return null
  const match = API_KEY_PATTERN.exec(text)
  return match ? { prefix: match[1], secret: match[2] } : null
}
