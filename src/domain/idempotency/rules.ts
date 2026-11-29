/**
 * How long idempotency records live, as pure functions of the clock.
 *
 * A record is `pending` while the first request runs and `complete` once
 * its response is stored.
 *
 * - A complete record answers replays for 24 hours. After that the key
 *   is free again, even for a different request.
 * - A pending record holds its key for one minute, the longest a request
 *   should take. Past that it has expired, but it can only be taken over
 *   after a grace period on top, so a request that is slow rather than
 *   dead is not run a second time by an impatient retry.
 */
export const COMPLETE_TTL_MS = 24 * 60 * 60_000
export const PENDING_TTL_MS = 60_000
export const PENDING_GRACE_MS = 30_000

/** What a client is told to wait when no better estimate exists. */
export const DEFAULT_RETRY_AFTER_SECONDS = 1

export const IDEMPOTENCY_STATUSES = ['pending', 'complete'] as const
export type IdempotencyStatus = (typeof IDEMPOTENCY_STATUSES)[number]

/** The part of a stored record the rules look at. */
export interface RecordState {
  status: IdempotencyStatus
  requestHash: string
  expiresAt: Date
}

export function pendingExpiry(now: Date): Date {
  return new Date(now.getTime() + PENDING_TTL_MS)
}

export function completeExpiry(now: Date): Date {
  return new Date(now.getTime() + COMPLETE_TTL_MS)
}

/** The moment a record stops counting and its key can be used afresh. */
export function replaceableAt(record: RecordState): Date {
  const grace = record.status === 'pending' ? PENDING_GRACE_MS : 0
  return new Date(record.expiresAt.getTime() + grace)
}

export function isReplaceable(record: RecordState, now: Date): boolean {
  return now.getTime() >= replaceableAt(record).getTime()
}

/** Whole seconds until a pending record could be taken over. At least 1. */
export function retryAfterSeconds(record: RecordState, now: Date): number {
  const wait = replaceableAt(record).getTime() - now.getTime()
  return Math.max(DEFAULT_RETRY_AFTER_SECONDS, Math.ceil(wait / 1000))
}

export type Decision =
  /** No live record: run the work. `replaces` says an old one is in the way. */
  | { type: 'execute'; replaces: boolean }
  /** The work already ran: return the stored response. */
  | { type: 'replay' }
  /** The key belongs to a different request. */
  | { type: 'conflict' }
  /** The first request is still running. */
  | { type: 'in_progress'; retryAfterSeconds: number }

/**
 * What to do with a request, given the record stored under its key.
 *
 * Expiry is checked before the hash on purpose: once a record can be
 * replaced, its key is as good as unused, and a different request under
 * it is not a conflict.
 */
export function decide(
  existing: RecordState | null,
  incomingHash: string,
  now: Date
): Decision {
  if (!existing) return { type: 'execute', replaces: false }
  if (isReplaceable(existing, now)) return { type: 'execute', replaces: true }
  if (existing.requestHash !== incomingHash) return { type: 'conflict' }
  if (existing.status === 'pending') {
    return {
      type: 'in_progress',
      retryAfterSeconds: retryAfterSeconds(existing, now),
    }
  }
  return { type: 'replay' }
}
