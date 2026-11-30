import 'server-only'

import { isReasonCode } from '~domain/shared/reason-code'

import type { ProviderKind } from './kinds'

/**
 * The codes an adapter uses when nothing more exact fits. An adapter
 * may add codes of its own, in the same upper snake case, for outcomes
 * a flow has to tell apart.
 */
export const PROVIDER_ERROR_CODES = {
  /** The provider could not be reached, or said it is down. */
  unavailable: 'PROVIDER_UNAVAILABLE',
  /** No answer in time. The call may have gone through all the same. */
  timeout: 'PROVIDER_TIMEOUT',
  /** The provider understood the request and said no. */
  rejected: 'PROVIDER_REJECTED',
  /** The request was wrong. A bug on this side, not an outage. */
  invalid_request: 'PROVIDER_INVALID_REQUEST',
  /** Anything else that was thrown. */
  unknown: 'PROVIDER_UNKNOWN',
} as const

export interface ProviderErrorInit {
  /** Stable, in upper snake case. It can be stored as a reason code. */
  code: string
  /**
   * Whether the same call can succeed later. True for an outage or a
   * timeout. False for an answer that will not change, such as a
   * rejected transfer or a request the provider cannot read.
   */
  retryable: boolean
  /** For the log and the operator. Never shown to a customer. */
  message?: string
  /** The kind of provider that failed. */
  provider?: ProviderKind
  cause?: unknown
}

/**
 * What every adapter throws when a call fails, whatever the vendor
 * behind it. A flow reads two things from it: `retryable`, to decide
 * between trying again and giving up, and `code`, to say why.
 *
 * Throw it from an outbox handler or a sweeper for a failure worth
 * another attempt. For one that is final, catch it, move the record to
 * its failed state with `code` as the reason, and return.
 */
export class ProviderError extends Error {
  override name = 'ProviderError'
  readonly code: string
  readonly retryable: boolean
  readonly provider?: ProviderKind

  constructor(init: ProviderErrorInit) {
    if (!isReasonCode(init.code)) {
      throw new RangeError(
        'A provider error code is upper snake case, such as PROVIDER_REJECTED'
      )
    }
    super(init.message ?? init.code, { cause: init.cause })
    this.code = init.code
    this.retryable = init.retryable
    this.provider = init.provider
  }
}

/** A failed provider call, reduced to what a flow acts on. */
export interface ProviderFailure {
  code: string
  retryable: boolean
  /** For the log. At most 500 characters. */
  message: string
}

// Node and fetch errors that mean the other side could not be reached
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
])

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

// What an aborted fetch and AbortSignal.timeout() reject with
const TIMEOUT_NAMES = new Set(['AbortError', 'TimeoutError'])

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500)

/**
 * Sorts anything a provider call can throw into a code and a decision
 * to retry or not.
 *
 * - A ProviderError says both itself, also when it is wrapped as the
 *   `cause` of another error.
 * - A network error or a timeout is worth another try.
 * - Anything else is PROVIDER_UNKNOWN and is retried as well. A flow
 *   that keeps trying ends up stuck where an operator can see it. A
 *   flow that gives up on a failure it did not understand may undo a
 *   transfer the provider went on to make, so when in doubt, try again.
 */
export function classifyProviderError(error: unknown): ProviderFailure {
  const seen = new Set<unknown>()
  for (
    let current = error;
    current instanceof Error && !seen.has(current);
    current = current.cause
  ) {
    seen.add(current)
    if (current instanceof ProviderError) {
      return {
        code: current.code,
        retryable: current.retryable,
        message: messageOf(current),
      }
    }
    const { code } = current as { code?: unknown }
    if (TIMEOUT_NAMES.has(current.name)) {
      return timeout(error)
    }
    if (typeof code === 'string') {
      if (TIMEOUT_CODES.has(code)) return timeout(error)
      if (UNREACHABLE_CODES.has(code)) {
        return {
          code: PROVIDER_ERROR_CODES.unavailable,
          retryable: true,
          message: messageOf(error),
        }
      }
    }
  }
  return {
    code: PROVIDER_ERROR_CODES.unknown,
    retryable: true,
    message: messageOf(error),
  }
}

const timeout = (error: unknown): ProviderFailure => ({
  code: PROVIDER_ERROR_CODES.timeout,
  retryable: true,
  message: messageOf(error),
})

/** Whether a failed provider call is worth another attempt. */
export function isRetryable(error: unknown): boolean {
  return classifyProviderError(error).retryable
}
