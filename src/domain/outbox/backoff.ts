/**
 * How long a failed event waits before its next attempt.
 *
 * The wait doubles with each failure up to a cap, so a provider that is
 * down is not hammered. Half of each wait is random ("equal jitter"), so
 * events that failed together do not all come back at the same instant.
 */
export interface BackoffOptions {
  /** Wait after the first failure, before jitter. */
  baseMs: number
  /** Growth per further failure. */
  factor: number
  /** The longest wait, before jitter. */
  capMs: number
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  baseMs: 1_000,
  factor: 2,
  capMs: 5 * 60_000,
}

/** The wait before jitter: base * factor^(attempts - 1), up to the cap. */
export function backoffCeilingMs(
  attempts: number,
  options: BackoffOptions = DEFAULT_BACKOFF
): number {
  let wait = options.baseMs
  for (let done = 1; done < attempts && wait < options.capMs; done += 1) {
    wait *= options.factor
  }
  return Math.min(wait, options.capMs)
}

/**
 * The wait after `attempts` failed attempts.
 *
 * `random` is a number from 0 (inclusive) to 1 (exclusive). The caller
 * passes it in, which keeps this function pure. The result lies between
 * half the ceiling and the ceiling, so each wait is at least as long as
 * the one before it until the cap is reached.
 */
export function backoffDelayMs(
  attempts: number,
  random: number,
  options: BackoffOptions = DEFAULT_BACKOFF
): number {
  const ceiling = backoffCeilingMs(Math.max(1, attempts), options)
  const jitter = Math.min(Math.max(random, 0), 1)
  return Math.floor(ceiling / 2 + (ceiling / 2) * jitter)
}

/**
 * How long an event waits in all, from its first failed attempt until
 * its last attempt starts, given how many attempts it has: the waits
 * after each attempt but the last, added up. Jitter puts the total
 * between the two bounds. Handler run time comes on top.
 */
export function retryWindowMs(
  maxAttempts: number,
  options: BackoffOptions = DEFAULT_BACKOFF
): { shortestMs: number; longestMs: number } {
  let shortestMs = 0
  let longestMs = 0
  for (let attempts = 1; attempts < maxAttempts; attempts += 1) {
    shortestMs += backoffDelayMs(attempts, 0, options)
    longestMs += backoffCeilingMs(attempts, options)
  }
  return { shortestMs, longestMs }
}
