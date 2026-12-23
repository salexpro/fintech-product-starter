import 'server-only'

import { parseIdempotencyKey } from '~domain/idempotency/key'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'

/**
 * The idempotency key a request was sent with, for the record it makes.
 * defineRoute has checked it by the time a handler runs. The record
 * keeps it too, under a unique index of its own (ADR 0005, layer 3).
 *
 * It is read as the idempotency record reads it, so a key sent again in
 * other letters is the same key in both places.
 */
export const idempotencyKeyOf = (request: Request): string | null =>
  parseIdempotencyKey(request.headers.get(IDEMPOTENCY_KEY_HEADER))
