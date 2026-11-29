import type { Json } from '../shared/json'

/** The codes the API answers with when a key cannot be honoured. */
export const IDEMPOTENCY_ERROR_CODES = {
  conflict: 'IDEMPOTENCY_CONFLICT',
  in_progress: 'IDEMPOTENCY_IN_PROGRESS',
  resource_closed: 'IDEMPOTENCY_RESOURCE_CLOSED',
} as const

export type IdempotencyErrorCode =
  (typeof IDEMPOTENCY_ERROR_CODES)[keyof typeof IDEMPOTENCY_ERROR_CODES]

/**
 * Codes that mean the key is used up: it belongs to another request, or
 * to a resource that has ended. A client drops the key and starts a new
 * one. IN_PROGRESS is not among them: there the client waits and sends
 * the same key again.
 */
export const SPENT_KEY_CODES: readonly IdempotencyErrorCode[] = [
  IDEMPOTENCY_ERROR_CODES.conflict,
  IDEMPOTENCY_ERROR_CODES.resource_closed,
]

/** What a unit of work answers, and what is stored for replays. */
export interface IdempotentResponse {
  /** HTTP status. */
  status: number
  body: Json
  /**
   * The record the work created, if any. A replay checks that it has not
   * ended since (see `resource_closed`).
   */
  resourceType?: string
  resourceId?: string
}

export type IdempotentOutcome =
  /** First time: the work ran and its response was stored. */
  | { outcome: 'execute'; response: IdempotentResponse }
  /** Seen before: the stored response, and the work did not run. */
  | { outcome: 'replay'; response: IdempotentResponse }
  /** The same key with a different request. */
  | { outcome: 'conflict'; code: 'IDEMPOTENCY_CONFLICT' }
  /** The first request under this key has not finished. */
  | {
      outcome: 'in_progress'
      code: 'IDEMPOTENCY_IN_PROGRESS'
      retryAfterSeconds: number
    }
  /**
   * The stored response is for a resource that has since failed or been
   * cancelled. It is never handed back as a success.
   */
  | {
      outcome: 'resource_closed'
      code: 'IDEMPOTENCY_RESOURCE_CLOSED'
      resourceType: string
      resourceId: string
    }
