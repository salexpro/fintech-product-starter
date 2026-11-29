/**
 * Idempotency keys are UUIDs made by the client: version 4 (random) or
 * version 7 (time ordered). Anything else is refused, which keeps keys
 * unguessable and stops a client from using something meaningful, such
 * as an order number, that another request could collide with.
 */
export const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The key in lowercase, or null when it is not a version 4 or 7 UUID. */
export function parseIdempotencyKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const key = value.trim().toLowerCase()
  return IDEMPOTENCY_KEY_PATTERN.test(key) ? key : null
}

export function isIdempotencyKey(value: unknown): value is string {
  return parseIdempotencyKey(value) !== null
}
