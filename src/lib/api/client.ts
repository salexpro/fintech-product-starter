import createFetchClient, { type Middleware } from 'openapi-fetch'
import createQueryHooks from 'openapi-react-query'

import { coversOneRequest, type StepUpScope } from '~domain/step-up/policy'
import { authClient } from '~lib/auth/auth-client'

import { createSessionRefreshFetch } from './session-refresh-fetch'
import { apiErrorFrom, NoAnswerError, stepUpScopeOf } from './errors'
import { IDEMPOTENCY_KEY_HEADER } from './idempotency'
import { offlineWriteMiddleware } from './offline'
import { operations } from './operations.gen'
import type { paths } from './schema.gen'
import { stepUpRoutes } from './step-up-routes.gen'
import { movesMoney, writesMiddleware } from './writes'

/**
 * The typed client for this app's own API.
 *
 * Paths, parameters, bodies and responses come from schema.gen.ts,
 * which is generated from the route contracts. A call to a route that
 * does not exist, or with the wrong body, does not compile.
 *
 *   const { data } = await api.GET('/api/v1/me')
 *   const me = $api.useQuery('get', '/api/v1/me')
 *
 * What it adds to a plain fetch:
 * - A failed response is thrown as an ApiError with the problem's code
 *   and field errors. `data` is never undefined after an await.
 * - A 401 is retried once after a session refresh.
 * - An idempotent operation never leaves without an Idempotency-Key.
 * - A write is not sent while the browser is offline (offline.ts).
 * - After a write, pages of before it are not shown (writes.ts).
 */

const idempotentRoutes = new Set<string>(
  Object.values(operations)
    .filter((operation) => operation.idempotent)
    .map((operation) => `${operation.method} ${operation.path}`)
)

/** Whether the route of a request takes an idempotency key. */
export function isIdempotentRoute(method: string, schemaPath: string) {
  return idempotentRoutes.has(`${method.toUpperCase()} ${schemaPath}`)
}

/**
 * The types already make a caller pass the key, because the document
 * marks the header as required. This is the net under that: a call
 * that got past the types still goes out with a key. A key made here
 * is new for every attempt, so it protects one request from being
 * processed twice, and not a retry. Callers that retry pass their own
 * (see sendWithIdempotencyKey).
 */
export const idempotencyKeyMiddleware: Middleware = {
  onRequest({ request, schemaPath }) {
    if (
      isIdempotentRoute(request.method, schemaPath) &&
      !request.headers.has(IDEMPOTENCY_KEY_HEADER)
    ) {
      request.headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
    }
    return request
  },
}

const scopeOfRoute = (method: string, schemaPath: string) =>
  (stepUpRoutes as Record<string, Partial<Record<string, StepUpScope>>>)[
    schemaPath
  ]?.[method.toLowerCase()]

/** What was sent to a route whose code has to name it. Sending uses it up. */
const sentCopies = new WeakMap<Request, Request>()

/**
 * Turns every response that is not a success into a thrown ApiError. One
 * that asks for a code also carries the request it was the answer to, as
 * it was sent, so that the code can be asked for exactly that.
 */
export const throwProblemsMiddleware: Middleware = {
  onRequest({ request, schemaPath }) {
    const scope = scopeOfRoute(request.method, schemaPath)
    if (scope && coversOneRequest(scope)) {
      sentCopies.set(request, request.clone())
    }
    return undefined
  },
  async onResponse({ request, response, params, schemaPath }) {
    if (response.ok) return undefined
    const error = await apiErrorFrom(response)
    // Not the API's own words, so from something before it, such as a gateway
    // that stopped waiting
    if (
      response.status >= 500 &&
      error.problem === null &&
      movesMoney(request, schemaPath)
    ) {
      throw new NoAnswerError()
    }
    const sent = sentCopies.get(request)
    if (sent && stepUpScopeOf(error)) {
      const body = await sent.text()
      error.refusedRequest = {
        ...(params.path && {
          params: Object.fromEntries(
            Object.entries(params.path).map(([name, value]) => [
              name,
              String(value),
            ])
          ),
        }),
        ...(body && { body: JSON.parse(body) }),
      }
    }
    throw error
  },
}

export interface ApiClientOptions {
  /** Defaults to the origin of the page. */
  baseUrl?: string
  /** Asks the auth provider for a live session after a 401. */
  refresh?: () => Promise<boolean>
  fetch?: (input: Request) => Promise<Response>
}

export function createApiClient(options: ApiClientOptions = {}) {
  const client = createFetchClient<paths>({
    baseUrl:
      options.baseUrl ?? globalThis.location?.origin ?? 'http://localhost',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
    fetch: createSessionRefreshFetch({
      refresh: options.refresh ?? (() => authClient.refreshSession()),
      fetch: options.fetch,
    }),
  })
  client.use(
    offlineWriteMiddleware,
    idempotencyKeyMiddleware,
    throwProblemsMiddleware,
    // Last, so it sees an answer before one that is a problem is thrown
    writesMiddleware
  )
  return client
}

/** The client for this origin. */
export const api = createApiClient()

/** The same client as TanStack Query hooks and query options. */
export const $api = createQueryHooks(api)
