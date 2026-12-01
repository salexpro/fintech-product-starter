import 'server-only'

import { API_ERROR_CODES } from '~lib/api/problem'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'

/**
 * A page cursor for a list ordered by a bigint id, such as the audit log
 * and the outbox, through the shared codec (src/server/http/cursor.ts).
 *
 * The codec names the last row of a page by a time and a UUID. These
 * rows have no UUID of their own, so the id is written as the 32 hex
 * digits of one: row 42 is 00000000-0000-0000-0000-00000000002a. The
 * time is the row's own, for anyone who reads a cursor; the order is
 * the id's alone.
 */

const MAX_ID = (1n << 63n) - 1n

/** The id as a UUID-shaped text, in lowercase as the codec wants. */
function idAsUuid(id: bigint): string {
  const hex = id.toString(16).padStart(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The cursor for a page whose last row has this id and time. */
export function encodeRowCursor(
  row: { id: bigint; at: Date },
  list: string
): string {
  return encodeCursor({ at: row.at, id: idAsUuid(row.id) }, list)
}

/** The id the cursor names, or null for one this did not write for `list`. */
export function decodeRowCursor(text: string, list: string): bigint | null {
  const cursor = decodeCursor(text, list)
  if (!cursor) return null
  const id = BigInt(`0x${cursor.id.replaceAll('-', '')}`)
  return id >= 1n && id <= MAX_ID ? id : null
}

/** The answer to a cursor that is not one of the list's. */
export function invalidCursorProblem(): ApiProblem {
  return new ApiProblem({
    status: 422,
    code: API_ERROR_CODES.validation_failed,
    detail: 'The request is not valid.',
    errors: [
      {
        path: 'cursor',
        message: 'Not a cursor of this list. Start again from the first page.',
      },
    ],
  })
}
