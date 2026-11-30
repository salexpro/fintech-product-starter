/**
 * How long to wait before asking the broker about an order again.
 *
 * The first questions come quickly, because most orders fill within
 * seconds. An order that is still open after that, such as a limit
 * order waiting for its price, is asked about once a minute.
 */
const POLL_DELAYS_SECONDS = [2, 2, 3, 5, 8, 12, 20, 30, 45, 60] as const

/** The wait before attempt number `attempt` (1 is the first). */
export function orderPollDelayMs(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError('An attempt is a whole number, one or more')
  }
  const last = POLL_DELAYS_SECONDS.length - 1
  const index = attempt - 1 < last ? attempt - 1 : last
  return POLL_DELAYS_SECONDS[index] * 1000
}
