import 'server-only'

import { uuidV5 } from '~server/outbox/event-id'

/**
 * Ids that are worked out from what a record is, for the records a
 * retry has to land on again. The id is the reference of the record's
 * journals, so a retry posts under the same one, and the ledger can see
 * a replay (ADR 0005, layer 4) or refuse other amounts. The lock of a
 * market buy can have another amount, since each run takes a new price.
 *
 * An id is not a secret, and neither of these is meant to be one: every
 * read of a record asks whose it is.
 */

// The namespace for record ids. Any fixed UUID works; changing it would
// change every id, so it never changes.
const NAMESPACE = 'a4863e27-c81b-4967-afdc-253ecd9dbf42'

/** Named by its table first, so no two tables ever share an id. */
const idOf = (table: string, ...parts: string[]) =>
  // JSON keeps the parts apart, so ("a:b", "c") is never ("a", "b:c")
  uuidV5(JSON.stringify([table, ...parts]), NAMESPACE)

/**
 * The tables whose rows a request makes under an idempotency key. The
 * same key again fails on the primary key of one of these first, and
 * isIdempotencyKeyViolation reads that as the key being spent.
 */
export const REQUEST_TABLES = ['transfers', 'orders', 'conversions'] as const

/**
 * The id of a record a request makes: from the customer and the
 * idempotency key, the columns of the table's unique index on the key,
 * exactly as they are stored. So a second row that the index would
 * refuse has the id of the first, and one it would take has its own.
 * Without a key every call makes a new record, with a random id.
 */
export function requestRecordId(
  table: (typeof REQUEST_TABLES)[number],
  customerId: string,
  idempotencyKey: string | null | undefined
): string {
  return typeof idempotencyKey === 'string'
    ? idOf(table, customerId, idempotencyKey)
    : crypto.randomUUID()
}

/**
 * The id of a fill: from its order and the broker's id for it, which is
 * unique within the order. A run that took the broker's answer in and
 * was lost before its commit gives the fill the same id the next time.
 */
export const fillRecordId = (orderId: string, providerFillId: string) =>
  idOf('order_fills', orderId, providerFillId)
