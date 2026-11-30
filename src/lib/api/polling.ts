import { isApiError } from './errors'

/**
 * How a screen asks again for a record that moves by itself, such as a
 * transfer, an order or an application.
 *
 * Asking every 2 seconds is right while a record is moving and wrong
 * for one that waits for a person: a transfer in review for days would
 * be fetched 40,000 times a day by one open tab. So the interval grows
 * with the time since the record last changed, and the screen also
 * refetches when the person comes back to the tab.
 *
 *     useQuery({
 *       ...transferQuery(id),
 *       refetchInterval: (query) =>
 *         stopOnClientError(query.state.error)
 *           ? false
 *           : pollInterval({
 *               isFinal: query.state.data?.transfer.final ?? false,
 *               lastChangedAt: query.state.data?.transfer.updatedAt,
 *               now: Date.now(),
 *             }),
 *     })
 *
 * A list polls its first page only. Later pages are older rows, and
 * refetching every loaded page multiplies the cost by the pages.
 */

const SECOND = 1000
const MINUTE = 60 * SECOND

/** While the record changed less than a minute ago. */
export const POLL_FAST_MS = 2 * SECOND
/** From a minute after the last change. */
export const POLL_SLOW_MS = 30 * SECOND
/** From ten minutes after the last change, for as long as it waits. */
export const POLL_SLOWEST_MS = 60 * SECOND

const FAST_FOR_MS = MINUTE
const SLOW_FOR_MS = 10 * MINUTE

export interface PollFacts {
  /** The record has its final answer. Nothing will change by itself. */
  isFinal: boolean
  /**
   * When the record last changed, as a Date, a time in ms or the ISO
   * string the API sends. Unknown counts as just now.
   */
  lastChangedAt: Date | string | number | null | undefined
  /** The time now, in ms or as a Date. */
  now: Date | number
}

function timeOf(value: Date | string | number): number {
  return value instanceof Date
    ? value.getTime()
    : typeof value === 'number'
      ? value
      : Date.parse(value)
}

/**
 * How long to wait before asking again, for `refetchInterval`, or false
 * to stop: 2 s for the first minute after the last change, 30 s until
 * ten minutes, then 60 s. A time it cannot read, or one ahead of this
 * clock, counts as just changed.
 */
export function pollInterval({
  isFinal,
  lastChangedAt,
  now,
}: PollFacts): number | false {
  if (isFinal) return false
  if (lastChangedAt === null || lastChangedAt === undefined) {
    return POLL_FAST_MS
  }
  const age = timeOf(now) - timeOf(lastChangedAt)
  if (!Number.isFinite(age) || age < FAST_FOR_MS) return POLL_FAST_MS
  return age < SLOW_FOR_MS ? POLL_SLOW_MS : POLL_SLOWEST_MS
}

/**
 * Whether polling should stop after this error: true for a 4xx answer,
 * such as a record that is gone (404) or a session that ended (401).
 * Asking again gets the same answer. A 408 or 429 says to wait, not to
 * stop, and a 5xx or a lost connection may pass.
 */
export function stopOnClientError(error: unknown): boolean {
  if (!isApiError(error)) return false
  if (error.status === 408 || error.status === 429) return false
  return error.status >= 400 && error.status < 500
}

/**
 * Whether to show the error card in place of the content: only when
 * there is no data to show. A background poll that fails keeps the
 * record on screen, and the screen may add a small notice.
 */
export function showsLoadError(query: {
  isError: boolean
  data: unknown
}): boolean {
  return query.isError && query.data === undefined
}
