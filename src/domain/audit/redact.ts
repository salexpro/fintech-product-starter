/**
 * Removes secrets and sensitive personal data from a value before it is
 * stored in the audit log or written to a log line. The audit log is
 * append-only, so a secret that gets in can never be taken out again.
 *
 * Redaction is by key name. A key matches when, lowercased and stripped
 * of separators, it contains one of the words below or equals one of the
 * short ones. `accessToken`, `access_token` and `x-api-key` all match.
 */
export const REDACTED = '[redacted]'

// A key that contains any of these is redacted
const SENSITIVE_PARTS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'authorization',
  'cookie',
  'apikey',
  'privatekey',
  'credential',
  'signature',
  'mnemonic',
  'seedphrase',
  'cardnumber',
  'accountnumber',
  'routingnumber',
  'taxid',
  'nationalid',
  'dateofbirth',
  'totp',
]

// Short words that would match too much as a part: "pin" is in
// "shipping". These must be the whole key.
const SENSITIVE_KEYS = new Set([
  'pin',
  'pan',
  'cvv',
  'cvc',
  'ssn',
  'otp',
  'iban',
  'dob',
  'seed',
])

const MAX_DEPTH = 12

export function isSensitiveKey(key: string): boolean {
  const normal = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  return (
    SENSITIVE_KEYS.has(normal) ||
    SENSITIVE_PARTS.some((part) => normal.includes(part))
  )
}

/** JSON values, which is what redact returns. */
export type Json =
  string | number | boolean | null | Json[] | { [key: string]: Json }

function walk(value: unknown, depth: number, seen: WeakSet<object>): Json {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  // Amounts are bigint. JSON has no such type, so they become strings.
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value !== 'object') return null
  if (depth >= MAX_DEPTH || seen.has(value)) return '[truncated]'

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => walk(item, depth + 1, seen))
    }
    const out: { [key: string]: Json } = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === 'function') continue
      out[key] = isSensitiveKey(key) ? REDACTED : walk(item, depth + 1, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * A copy of `value` that is safe to store: sensitive keys are masked at
 * any depth, bigints become strings, dates become ISO strings, and
 * functions and undefined are dropped. The input is not changed.
 */
export function redact(value: unknown): Json {
  return walk(value, 0, new WeakSet())
}
