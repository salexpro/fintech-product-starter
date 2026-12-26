import 'server-only'

import { REQUEST_TABLES } from './record-id'

// Node and driver errors that mean "could not reach the database"
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
])

// SQLSTATE classes: 08 connection exception, 53 insufficient resources,
// 57 operator intervention (shutdown, cannot connect now), 58 system error.
// And two states with which Postgres ends the connection as well: a
// transaction that did nothing for too long, or that took too long in all
const UNAVAILABLE_STATES = /^(?:(?:08|53|57|58)[0-9A-Z]{3}|25P03|25P04)$/

const CONNECTION_MESSAGES =
  /connection terminated|client has encountered a connection error|timeout exceeded when trying to connect|the database system is (starting up|shutting down)/i

/**
 * Whether an error means the database is unreachable or unable to
 * answer, as opposed to a query that is wrong. Drizzle and Better Auth
 * wrap driver errors, so this walks the `cause` chain.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as { code?: unknown }
    if (typeof code === 'string') {
      if (CONNECTION_CODES.has(code)) return true
      if (UNAVAILABLE_STATES.test(code)) return true
    }
    if (CONNECTION_MESSAGES.test(current.message)) return true
    // An AggregateError from a failed connect holds one error per address
    if (current instanceof AggregateError) {
      if (current.errors.some((inner) => isDatabaseUnavailable(inner))) {
        return true
      }
    }
  }
  return false
}

// SQLSTATE lock_not_available: the wait hit lock_timeout
const LOCK_NOT_AVAILABLE = '55P03'
// SQLSTATE deadlock_detected
const DEADLOCK_DETECTED = '40P01'

/** Whether an error has this SQLSTATE. Walks the `cause` chain. */
function hasState(error: unknown, state: string): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === state) return true
  }
  return false
}

/** Whether a statement gave up waiting for a lock. */
export const isLockTimeout = (error: unknown) =>
  hasState(error, LOCK_NOT_AVAILABLE)

/** Whether Postgres ended a statement, since two waited for each other. */
export const isDeadlock = (error: unknown) => hasState(error, DEADLOCK_DETECTED)

/**
 * How a unique index that holds a client's idempotency key ends its
 * name: `<table>_idempotency_key`, as `transfers_idempotency_key` on
 * `(customer_id, idempotency_key)`. A test checks every unique index
 * with an `idempotency_key` column against it.
 */
export const IDEMPOTENCY_KEY_INDEX_SUFFIX = '_idempotency_key'

/**
 * The primary keys that are derived from an idempotency key
 * (requestRecordId). Postgres checks a primary key before the index on
 * the key, so the same key again fails here first.
 */
const KEYED_PRIMARY_KEYS: readonly string[] = REQUEST_TABLES.map(
  (table) => `${table}_pkey`
)

/**
 * Whether an error is a unique violation (SQLSTATE 23505) of an index
 * that holds an idempotency key, or of a primary key made from one: the
 * same key reached the table a second time. That is layer 3 of
 * idempotency (ADR 0005) doing its job after the idempotency record has
 * gone, not a bug. It walks the `cause` chain, as Drizzle wraps the
 * driver's error.
 */
export function isIdempotencyKeyViolation(error: unknown): boolean {
  const seen = new Set<unknown>()
  for (
    let current = error;
    current instanceof Error && !seen.has(current);
    current = current.cause
  ) {
    seen.add(current)
    const { code, constraint } = current as {
      code?: unknown
      constraint?: unknown
    }
    if (
      code === '23505' &&
      typeof constraint === 'string' &&
      (constraint.endsWith(IDEMPOTENCY_KEY_INDEX_SUFFIX) ||
        KEYED_PRIMARY_KEYS.includes(constraint))
    ) {
      return true
    }
  }
  return false
}
