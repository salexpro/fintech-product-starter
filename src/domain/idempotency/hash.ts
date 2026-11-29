import { sha256Hex } from '../shared/sha256'

/**
 * JSON with one spelling per value: object keys are sorted, undefined
 * fields are left out, and bigints and dates are written as strings.
 * Two requests that mean the same thing serialize to the same text,
 * however the caller built the object.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Cannot hash a number that is not finite')
    }
    return JSON.stringify(value)
  }
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const fields = Object.entries(value)
      .filter(([, item]) => item !== undefined && typeof item !== 'function')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    return `{${fields.join(',')}}`
  }
  throw new TypeError(`Cannot hash a value of type ${typeof value}`)
}

export interface HashedRequest {
  method: string
  /** The path with its parameters filled in, without the query string. */
  path: string
  body: unknown
}

/**
 * The fingerprint of a request, stored with its idempotency key. A
 * second request under the same key must have the same fingerprint, or
 * it is a different request and gets a conflict.
 */
export function requestHash({ method, path, body }: HashedRequest): string {
  return sha256Hex(
    canonicalJson(['request.v1', method.toUpperCase(), path, body ?? null])
  )
}
