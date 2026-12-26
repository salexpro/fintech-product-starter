import 'server-only'

import type { RoomStop } from '~domain/limits/room'
import {
  API_ERROR_CODES,
  PROBLEM_CONTENT_TYPE,
  type FieldProblem,
  type Problem,
  type ProblemCode,
} from '~lib/api/problem'

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
}

export interface ProblemInit {
  status: number
  code: ProblemCode
  detail?: string
  errors?: FieldProblem[]
  scope?: string
  retryAfterSeconds?: number
  /** How much may move instead, when there is no room for the amount. */
  room?: {
    now: string
    stop: RoomStop
    next: { at: string; more: string } | null
  }
  /** From the health check alone, which has the same field when all is well. */
  ledger?: 'unreachable'
}

/**
 * An error a handler throws to answer with a problem document. Anything
 * else that is thrown becomes a 500 with no detail, so only what is
 * written here on purpose ever reaches a client.
 *
 * Inside an idempotent route a thrown problem rolls the transaction back
 * and stores nothing, so the client can fix the request and send it
 * again under the same key.
 */
export class ApiProblem extends Error {
  override name = 'ApiProblem'
  readonly status: number
  readonly code: ProblemCode
  readonly detail?: string
  readonly errors?: FieldProblem[]
  readonly scope?: string
  readonly retryAfterSeconds?: number
  readonly room?: ProblemInit['room']
  readonly ledger?: 'unreachable'

  constructor(init: ProblemInit) {
    super(init.detail ?? init.code)
    this.status = init.status
    this.code = init.code
    this.detail = init.detail
    this.errors = init.errors
    this.scope = init.scope
    this.retryAfterSeconds = init.retryAfterSeconds
    this.room = init.room
    this.ledger = init.ledger
  }
}

/** There is no session, or it has ended. */
export const notSignedIn = () =>
  new ApiProblem({
    status: 401,
    code: API_ERROR_CODES.unauthenticated,
    detail: 'Sign in to continue.',
  })

export function problemBody(
  init: ProblemInit,
  requestId?: string
): Problem & Pick<ProblemInit, 'ledger' | 'room'> {
  return {
    type: 'about:blank',
    title: TITLES[init.status] ?? 'Error',
    status: init.status,
    code: init.code,
    ...(init.detail ? { detail: init.detail } : {}),
    ...(requestId ? { requestId } : {}),
    ...(init.errors?.length ? { errors: init.errors } : {}),
    ...(init.scope ? { scope: init.scope } : {}),
    ...(init.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: init.retryAfterSeconds }
      : {}),
    ...(init.room ? { room: init.room } : {}),
    ...(init.ledger ? { ledger: init.ledger } : {}),
  }
}

/** A problem document as a response. Never cached. */
export function problemResponse(
  init: ProblemInit,
  options: { requestId?: string; headers?: HeadersInit } = {}
): Response {
  const headers = new Headers(options.headers)
  headers.set('content-type', PROBLEM_CONTENT_TYPE)
  headers.set('cache-control', 'no-store')
  if (options.requestId) headers.set('x-request-id', options.requestId)
  if (init.retryAfterSeconds !== undefined) {
    headers.set('retry-after', String(Math.max(1, init.retryAfterSeconds)))
  }
  return new Response(JSON.stringify(problemBody(init, options.requestId)), {
    status: init.status,
    headers,
  })
}
