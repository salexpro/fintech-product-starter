import { isStepUpScope, type StepUpScope } from '~domain/step-up/policy'

import { isOfflineError } from './offline'
import {
  API_ERROR_CODES,
  parseProblem,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from './problem'
import type { ApprovedRequest } from './types'

/**
 * A failed API call. The client throws one for every response that is
 * not a success, so callers and TanStack Query see failures as errors
 * and never as data.
 *
 * Branch on `code`, which is stable. Show `message`, which is written
 * for people.
 */
export class ApiError extends Error {
  override name = 'ApiError'
  readonly status: number
  /** The problem's code, or HTTP_<status> when the body was not a problem. */
  readonly code: string
  /** The parsed problem document, when the server sent one. */
  readonly problem: Problem | null
  readonly requestId?: string
  /** The first message for each field, by dotted path. */
  readonly fieldErrors: Readonly<Record<string, string>>
  readonly retryAfterSeconds?: number
  /**
   * With STEP_UP_REQUIRED, the request the server turned away: the code
   * has to be asked for this one. The API client sets it, from what it
   * sent, where the scope covers one request.
   */
  refusedRequest?: ApprovedRequest

  constructor(status: number, problem: Problem | null, requestId?: string) {
    super(problem?.detail || problem?.title || `Request failed (${status})`)
    this.status = status
    this.code = problem?.code ?? `HTTP_${status}`
    this.problem = problem
    this.requestId = problem?.requestId ?? requestId
    this.fieldErrors = fieldErrorsOf(problem)
    this.retryAfterSeconds = problem?.retryAfterSeconds
  }
}

/**
 * Field errors as a map from path to message, ready for a form. A field
 * with several problems shows the first. An error without a path
 * belongs to the whole form and is left out here.
 */
export function fieldErrorsOf(problem: Problem | null): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const { path, message } of problem?.errors ?? []) {
    if (path && !(path in errors)) errors[path] = message
  }
  return errors
}

/** Builds the error for a failed response. Reads a copy of the body. */
export async function apiErrorFrom(response: Response): Promise<ApiError> {
  const type = response.headers.get('content-type') ?? ''
  let problem: Problem | null = null
  if (type.includes(PROBLEM_CONTENT_TYPE) || type.includes('json')) {
    problem = parseProblem(
      await response
        .clone()
        .json()
        .catch(() => null)
    )
  }
  return new ApiError(
    response.status,
    problem,
    response.headers.get('x-request-id') ?? undefined
  )
}

/**
 * Money was asked to move, and no answer came. The server may have done it:
 * nobody knows until they look. Pressing the button again is safe, since the
 * same content goes out under the same key (createIdempotencyKeys).
 */
export class NoAnswerError extends Error {
  override name = 'NoAnswerError'
  constructor() {
    super(
      'We got no answer. It may have gone through, so check your list before you try again.'
    )
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

/** Whether the session is gone and the person has to sign in again. */
export function isUnauthenticated(error: unknown): boolean {
  return isApiError(error) && error.code === API_ERROR_CODES.unauthenticated
}

/**
 * Whether a write was refused because the record changed after it was
 * loaded. The answer to that is to load the record again and let the
 * person look before they act, never to send the same request again.
 */
export function isStaleRecord(error: unknown): boolean {
  return (
    isApiError(error) &&
    error.status === 409 &&
    error.code === API_ERROR_CODES.stale_record
  )
}

/**
 * The scope the server wants a verification for, or null when the error
 * is anything else. Matched by status and code together, and only for a
 * scope this build knows.
 */
export function stepUpScopeOf(error: unknown): StepUpScope | null {
  if (!isApiError(error)) return null
  if (error.status !== 403 || error.code !== 'STEP_UP_REQUIRED') return null
  const scope = error.problem?.scope
  return isStepUpScope(scope) ? scope : null
}

/** A sentence to show for any thrown value. Never shows a stack or a code. */
export function errorMessage(
  error: unknown,
  fallback = 'That did not go through. Try again.'
): string {
  if (isApiError(error)) {
    if (error.status >= 500 && !error.problem?.detail) return fallback
    return error.message
  }
  // A write refused before it left: nothing reached the server
  if (isOfflineError(error)) return error.message
  if (error instanceof NoAnswerError) return error.message
  // fetch rejects with a TypeError when the network is down
  if (error instanceof TypeError) {
    return 'No connection. Check your network and try again.'
  }
  return fallback
}
