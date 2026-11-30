import 'server-only'

/**
 * The cursor of every list the API pages through by key.
 *
 * A page ends on a row, and the next page starts after it. The cursor
 * names that row by the time the list is sorted on and its id. The
 * client gets it as an opaque string, safe in a URL, and hands it back
 * as it got it.
 *
 * A cursor comes back from outside, so anyone can craft one. A time
 * that JavaScript reads but Postgres does not, such as year zero or
 * `+275760-09-13T00:00:00.000Z`, used to reach the query and answer
 * 500. So a cursor is read back only in the one form it is written in:
 * a time in the canonical ISO form, within the years this product can
 * have rows for, and a lowercase UUID. Anything else is null, and the
 * route answers 422 with `path: cursor`.
 */

/** Where a page of a list ended: the sort time and id of its last row. */
export interface PageCursor {
  at: Date
  id: string
}

/** The one form a time is written in, to the millisecond, in UTC. */
const CANONICAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** The ids are UUIDs, and Postgres writes them in lowercase. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The times a cursor may hold. No row of this product is older than
 * 1970, and the canonical form ends with the year 9999.
 */
const EARLIEST = Date.UTC(1970, 0, 1)
const LATEST = Date.UTC(9999, 11, 31, 23, 59, 59, 999)

function inRange(at: Date): boolean {
  const time = at.getTime()
  return time >= EARLIEST && time <= LATEST
}

/**
 * The cursor for a page that ended on this row. `list` ties it to one
 * list, such as one filter of a queue, so a cursor of another list is
 * refused rather than read as this one's.
 */
export function encodeCursor(cursor: PageCursor, list = ''): string {
  return Buffer.from(
    JSON.stringify([list, cursor.at.toISOString(), cursor.id])
  ).toString('base64url')
}

/**
 * The row a cursor names, or null for anything this did not write for
 * this list.
 */
export function decodeCursor(text: string, list = ''): PageCursor | null {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!Array.isArray(value) || value.length !== 3) return null
  const [given, at, id] = value as unknown[]
  if (given !== list || typeof at !== 'string' || typeof id !== 'string') {
    return null
  }
  if (!CANONICAL_TIME.test(at) || !UUID.test(id)) return null
  const date = new Date(at)
  // Also refuses a day that does not exist, such as 30 February, which
  // a Date rolls over into March
  if (!inRange(date) || date.toISOString() !== at) return null
  return { at: date, id }
}
