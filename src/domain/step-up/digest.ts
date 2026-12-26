import { canonicalJson } from '../idempotency/hash'
import { sha256Hex } from '../shared/sha256'

/**
 * A request behind step-up, as its route reads it: checked against the
 * contract, so that what the route would drop or tidy is gone.
 */
export interface ProtectedRequest {
  /** The operation, as its contract names it. */
  operationId: string
  /** What its path names, such as the id of a hold. */
  params?: unknown
  query?: unknown
  body?: unknown
}

/**
 * The digest of everything a request says. A grant for one request keeps
 * it, and the guard lets a request through only with a grant that has the
 * same one.
 *
 * It is made of the whole request and not of the fields that matter today.
 * A field that a route gets later is covered without anybody remembering
 * to add it here. Two requests are the same when every field is: "5.0" is
 * not "5.00", since only the server says what is the same, and it does not
 * have to guess.
 */
export function requestDigest({
  operationId,
  params,
  query,
  body,
}: ProtectedRequest): string {
  return sha256Hex(
    canonicalJson([
      'step-up.v1',
      operationId,
      params ?? null,
      query ?? null,
      body ?? null,
    ])
  )
}
