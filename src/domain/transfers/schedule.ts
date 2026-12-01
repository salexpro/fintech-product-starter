/**
 * When a transfer that waits for a provider is asked about again.
 *
 * This phase polls: nothing calls the app back. A transfer stores when
 * to ask next, and a sweeper asks when that time comes (ADR 0007). The
 * numbers here suit a mock that settles in seconds and a demo that a
 * person watches. A real rail takes hours or days, and would get
 * longer waits, not a different design.
 */

/** The first checks come this often, in seconds. */
const QUICK_CHECK_SECONDS = 5

/** How many checks come that often before the wait starts to grow. */
const QUICK_CHECKS = 6

/** The longest wait between two checks, in seconds. */
const SLOW_CHECK_SECONDS = 60

/**
 * How long to wait before the next status check, in seconds.
 * `checksMade` is how often the provider has been asked so far.
 *
 * Six checks five seconds apart, for the person who is watching. Then
 * the wait doubles up to a minute, for a transfer that takes its time.
 */
export function statusCheckDelaySeconds(checksMade: number): number {
  if (!Number.isInteger(checksMade) || checksMade < 0) {
    throw new RangeError('The count of checks is a whole number, zero or more')
  }
  let wait = QUICK_CHECK_SECONDS
  for (
    let check = QUICK_CHECKS;
    check <= checksMade && wait < SLOW_CHECK_SECONDS;
    check += 1
  ) {
    wait *= 2
  }
  return wait < SLOW_CHECK_SECONDS ? wait : SLOW_CHECK_SECONDS
}

/**
 * How often a transfer that has not settled is asked about before it
 * is parked for a person. The retry lane ends here: the customer keeps
 * seeing "processing", and nothing is undone, because a transfer the
 * provider is still working on may yet go through.
 */
export const MAX_STATUS_CHECKS = 40

/**
 * How long after a bank transfer settled the bank can still send it
 * back, in hours: 60 days. A real bank returns a payment days or weeks
 * later, for a closed account, a payment the account holder disputes
 * or one they never allowed. Without a callback, the only way to learn
 * of a return is to ask, so the app keeps asking for this long. The
 * setting is BANK_RETURN_WINDOW_HOURS (src/server/env.ts).
 */
export const BANK_RETURN_WINDOW_HOURS = 60 * 24

/**
 * The window with the mock bank, in hours. Its late returns come
 * within a minute of the settlement, so the demo watches for an hour
 * and not for two months.
 */
export const DEMO_BANK_RETURN_WINDOW_HOURS = 1

/** The first five minutes after a settlement, in seconds. */
const RETURN_QUICK_SECONDS = 5 * 60

/** The first day after a settlement, in seconds. */
const RETURN_FIRST_DAY_SECONDS = 24 * 3600

/**
 * How long to wait before the next check for a return, in seconds.
 * `sinceSettledSeconds` is how long ago the transfer settled.
 *
 * Every 30 seconds for the first five minutes, for the person who is
 * watching. Then hourly for the rest of the first day, when a bank
 * returns most of what it returns. Then daily until the window ends.
 */
export function returnCheckDelaySeconds(sinceSettledSeconds: number): number {
  if (!(sinceSettledSeconds >= 0)) {
    throw new RangeError('A return check comes after the settlement')
  }
  if (sinceSettledSeconds < RETURN_QUICK_SECONDS) return 30
  if (sinceSettledSeconds < RETURN_FIRST_DAY_SECONDS) return 3600
  return 86_400
}

/**
 * When to ask about a settled bank transfer next, or null when the
 * return window has closed and the watch ends.
 *
 * A check never comes later than the end of the window, and the last
 * one comes right at it, so a return the bank sends within the window
 * is always seen. `windowSeconds` of zero watches nothing.
 */
export function nextReturnCheckAt(input: {
  settledAt: Date
  now: Date
  windowSeconds: number
}): Date | null {
  const { settledAt, now, windowSeconds } = input
  if (!Number.isInteger(windowSeconds) || windowSeconds < 0) {
    throw new RangeError('A return window is a whole number of seconds')
  }
  const end = settledAt.getTime() + windowSeconds * 1000
  if (now.getTime() >= end) return null
  const since = Math.max(0, now.getTime() - settledAt.getTime()) / 1000
  const next = now.getTime() + returnCheckDelaySeconds(since) * 1000
  return new Date(next < end ? next : end)
}
