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
 * How long a settled bank transfer is still asked about, in seconds. A
 * bank can send a transfer back after it settled, and without a
 * callback the only way to learn of it is to ask.
 */
export const RETURN_WATCH_SECONDS = 300

/** How often a settled bank transfer is asked about, in seconds. */
export const RETURN_WATCH_INTERVAL_SECONDS = 30
