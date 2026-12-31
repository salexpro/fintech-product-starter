import 'server-only'

import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import type { ApiKeyScope } from '~domain/integrations/api-keys'
import { isOpenInStaffHold, type StepUpScope } from '~domain/step-up/policy'
import type { ProblemCode } from '~lib/api/problem'
import { demoProblemsOf } from '~server/demo/limits'

import type { RateLimitRule } from './rate-limit'

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

/** Who may call a route. */
export const ROUTE_AUTH_KINDS = [
  /** Anyone on the internet. No session is read. */
  'public',
  /** A signed-in user. Answers 401 without a session. */
  'session',
  /**
   * A scheduler, such as the platform's cron or a workflow. The caller
   * sends the deployment's CRON_SECRET as a bearer token. There is no
   * session and no user, and a deployment without the secret answers
   * 503 and runs nothing.
   */
  'cron',
  /**
   * Another system of the business, with an API key as a bearer token
   * (src/server/integrations/api-keys.ts). Only the partner API under
   * /api/partner takes one, and it takes nothing else: no session, no
   * cookie. It only reads.
   */
  'api_key',
] as const
export type RouteAuth = (typeof ROUTE_AUTH_KINDS)[number]

export interface RequestSpec {
  /** The `{name}` parts of the path. Values arrive as strings. */
  params?: z.ZodObject
  query?: z.ZodObject
  /** A JSON body. */
  body?: z.ZodType
}

export interface ResponseSpec {
  description: string
  body: z.ZodType
}

/** An error this route answers with for a reason of its own. */
export interface RouteProblem {
  status: number
  code: ProblemCode
  description: string
}

/**
 * Everything there is to know about one API route, as data.
 *
 * The same object drives three things, so they cannot disagree: what
 * defineRoute enforces at run time, the OpenAPI document and the typed
 * client generated from it, and the tests that walk every route.
 *
 * Every setting is written out, including the ones that are off. A
 * route that needs no step-up says `stepUp: null`, so adding a route
 * means deciding each of them.
 */
export interface RouteContract<
  Request extends RequestSpec = RequestSpec,
  Responses extends Record<number, ResponseSpec> = Record<number, ResponseSpec>,
  Auth extends RouteAuth = RouteAuth,
  Resource extends string | null = string | null,
> {
  /** The name of the operation in the client: camelCase and unique. */
  operationId: string
  method: HttpMethod
  /** The path as OpenAPI writes it: /api/v1/things/{thingId}. */
  path: string
  summary: string
  description?: string
  /** Groups operations in the API reference. */
  tag: string
  /**
   * `public` needs no session. `session` answers 401 without one.
   * `cron` is for a scheduler that sends the CRON_SECRET.
   */
  auth: Auth
  /** The permission the caller's roles must hold, if any. */
  permission: Permission | null
  /**
   * The scope the API key must hold. Set on a route with `auth:
   * 'api_key'`, and only there.
   */
  keyScope?: ApiKeyScope
  /**
   * The step-up scope a fresh grant is needed for, if any. A scope whose
   * grant covers one request (coversOneRequest) guards one route, and
   * that route takes no query, since a request for a code names none.
   */
  stepUp: StepUpScope | null
  /** Whether the route takes an Idempotency-Key and runs its work once. */
  idempotent: boolean
  /**
   * True for a POST that changes nothing. It is one only because what it
   * takes has no place in a URL, such as the name somebody looks for.
   */
  readsOnly?: true
  /**
   * The kind of record the route creates, such as `transfer`, when that
   * record can later fail or be cancelled. Null for a route whose result
   * cannot go bad afterwards.
   *
   * A route that names one hands defineRoute a check for it, and its
   * handler says which record it made. A replay then asks the check
   * first, and answers 409 instead of an old success for a record that
   * has since failed or been cancelled (see ADR 0005).
   */
  resource: Resource
  /** Requests allowed per caller and window, if limited. */
  rateLimit: RateLimitRule | null
  /**
   * `own` for a write whose handler does its work on connections of its
   * own, as anything that goes through Better Auth does. The route then
   * holds no transaction around it, and hands it the pool.
   *
   * With one around it, each request would hold a connection and wait for
   * another. A few at once take every connection of the instance, and each
   * waits for the others.
   */
  transaction?: 'own'
  request: Request
  /** The successful answers, by status. Errors are problem documents. */
  responses: Responses
  problems?: readonly RouteProblem[]
}

export class ContractError extends Error {
  override name = 'ContractError'
}

/** The names in the `{braces}` of a path, in order. */
export function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
}

function check(contract: RouteContract, ok: boolean, message: string) {
  if (!ok) throw new ContractError(`${contract.operationId}: ${message}`)
}

/**
 * Declares a contract and refuses one that contradicts itself. The
 * checks run when the module loads, so a bad contract fails the build
 * and the tests, not a request.
 */
export function defineContract<
  const Request extends RequestSpec,
  const Responses extends Record<number, ResponseSpec>,
  const Auth extends RouteAuth,
  const Resource extends string | null,
>(
  contract: RouteContract<Request, Responses, Auth, Resource>
): RouteContract<Request, Responses, Auth, Resource> {
  const { method, path, request } = contract

  check(
    contract,
    /^[a-z][A-Za-z0-9]*$/.test(contract.operationId),
    'operationId must be camelCase'
  )
  check(
    contract,
    !contract.readsOnly ||
      (method === 'POST' && !contract.idempotent && contract.stepUp === null),
    'readsOnly is for a POST with no key and no step-up'
  )
  check(
    contract,
    /^\/api(\/(\{[A-Za-z][A-Za-z0-9]*\}|[a-z0-9][a-z0-9.-]*))+$/.test(path),
    'path must look like /api/things/{thingId}'
  )

  const inPath = pathParamNames(path).sort()
  const inSchema = Object.keys(request.params?.shape ?? {}).sort()
  check(
    contract,
    inPath.join() === inSchema.join(),
    'the path parameters and request.params must name the same things'
  )

  check(
    contract,
    method !== 'GET' || request.body === undefined,
    'a GET has no body'
  )
  check(
    contract,
    !contract.idempotent || method !== 'GET',
    'a GET needs no idempotency key'
  )
  check(
    contract,
    contract.resource === null || contract.idempotent,
    'a resource check is asked on a replay, so the route has to be idempotent'
  )
  check(
    contract,
    contract.resource === null || /^[a-z][a-z0-9_]*$/.test(contract.resource),
    'resource must be a name in snake_case'
  )
  check(
    contract,
    contract.transaction !== 'own' ||
      (!contract.idempotent && contract.stepUp === null),
    'a key and a step-up are spent in the transaction of the route, so it cannot leave that to its handler'
  )

  const partner = isPartnerPath(path)
  check(
    contract,
    partner === (contract.auth === 'api_key'),
    'a route under /api/partner takes an API key, and only such a route does'
  )
  check(
    contract,
    (contract.auth === 'api_key') === (contract.keyScope !== undefined),
    'a route that takes an API key names the scope it needs, and no other route does'
  )
  check(
    contract,
    contract.auth !== 'api_key' || method === 'GET',
    'the partner API only reads'
  )

  if (contract.auth !== 'session') {
    check(
      contract,
      contract.permission === null &&
        contract.stepUp === null &&
        !contract.idempotent,
      `a ${contract.auth} route cannot ask for a permission, step-up or a key: all three need a signed-in user`
    )
  }

  const statuses = Object.keys(contract.responses).map(Number)
  check(
    contract,
    statuses.length > 0 &&
      statuses.every((status) => status >= 200 && status < 300),
    'responses must list at least one status, all of them 2xx'
  )

  return contract
}

const describe = {
  unauthenticated: 'There is no session, or it has ended.',
  cronUnauthenticated: 'The bearer token is missing or is not the CRON_SECRET.',
  keyUnauthenticated:
    'The API key is missing, unknown, revoked or expired. Every one of these reads the same.',
  keyScope: 'The API key does not hold the scope this route needs.',
  cronNotConfigured:
    'This deployment has no CRON_SECRET, so its scheduled routes are off.',
  forbidden: "The caller's role does not hold the permission.",
  opsSession:
    "The credential is not a person's session, such as an API key. The ops console is for people.",
  crossSite: 'A browser sent this write from another site.',
  stepUpRequired:
    'There is no step-up grant that covers this request. Verify for `scope`, then send the request again with the same key.',
  staffHold:
    'The caller got back into their own account a short while ago. Until the hold is over the console lets them look, and freeze an account.',
  stepUpNotSupported:
    'The credential cannot show a prompt, so it can never verify.',
  stepUpUnavailable: 'The grant could not be checked. Nothing was changed.',
  rateLimited: 'Too many requests. `Retry-After` says when to try again.',
  validation: 'A field is missing or wrong. `errors` says which.',
  invalidJson: 'The body is not valid JSON.',
  tooLarge: 'The body is larger than 64 KiB.',
  mediaType: 'The body is not application/json.',
  keyRequired: 'The Idempotency-Key header is missing.',
  keyInvalid: 'The Idempotency-Key is not a version 4 or 7 UUID.',
  keyConflict:
    'The key was used before: for a different request, or for one whose answer is no longer kept. Use a new key.',
  keyInProgress: 'The first request with this key is still running.',
  busy: 'Another request, or a payment on its way, holds what this one needs and did not let go in time. Nothing was done. Send the same request again.',
  keyClosed:
    'The stored result is for a record that has since failed or been cancelled.',
  noDatabase: 'This deployment has no database yet.',
  noAuth: 'The selected auth provider is not wired.',
  unavailable: 'The database cannot be reached.',
  internal: 'Something went wrong on the server.',
} as const

/** Whether a path is one of the ops console's routes. */
export const isOpsPath = (path: string) => path.startsWith('/api/ops/')

/**
 * Whether the route is closed to a member of staff who got back into their own
 * account a short while ago: whatever the console changes, but a freeze.
 * Whoever took over a reviewer has more than one account to empty.
 */
export const isClosedInStaffHold = ({
  path,
  method,
  readsOnly,
  stepUp,
}: RouteContract): boolean =>
  isOpsPath(path) &&
  method !== 'GET' &&
  !readsOnly &&
  !(stepUp && isOpenInStaffHold(stepUp))

/** Whether a path is one of the partner API's routes, which take a key. */
export const isPartnerPath = (path: string) => path.startsWith('/api/partner/')

/**
 * Every problem a route can answer with: the ones its settings imply
 * and the ones it lists itself. The OpenAPI document is built from
 * this, so the reference shows exactly what defineRoute can send.
 */
export function problemsOf(contract: RouteContract): RouteProblem[] {
  const { request } = contract
  const session = contract.auth === 'session'
  const cron = contract.auth === 'cron'
  const keyed = contract.auth === 'api_key'
  const hasInput = Boolean(request.params ?? request.query ?? request.body)
  const usesDatabase =
    session ||
    cron ||
    keyed ||
    contract.rateLimit !== null ||
    contract.idempotent
  const problems: (RouteProblem | false)[] = [
    session && {
      status: 401,
      code: 'UNAUTHENTICATED',
      description: describe.unauthenticated,
    },
    cron && {
      status: 401,
      code: 'UNAUTHENTICATED',
      description: describe.cronUnauthenticated,
    },
    keyed && {
      status: 401,
      code: 'UNAUTHENTICATED',
      description: describe.keyUnauthenticated,
    },
    keyed && {
      status: 403,
      code: 'FORBIDDEN',
      description: describe.keyScope,
    },
    cron && {
      status: 503,
      code: 'CRON_NOT_CONFIGURED',
      description: describe.cronNotConfigured,
    },
    session &&
      contract.method !== 'GET' && {
        status: 403,
        code: 'CROSS_SITE_REQUEST',
        description: describe.crossSite,
      },
    session &&
      isOpsPath(contract.path) && {
        status: 403,
        code: 'OPS_SESSION_REQUIRED',
        description: describe.opsSession,
      },
    contract.permission !== null && {
      status: 403,
      code: 'FORBIDDEN',
      description: describe.forbidden,
    },
    isClosedInStaffHold(contract) && {
      status: 403,
      code: 'RECOVERY_HOLD',
      description: describe.staffHold,
    },
    contract.rateLimit !== null && {
      status: 429,
      code: 'RATE_LIMITED',
      description: describe.rateLimited,
    },
    hasInput && {
      status: 422,
      code: 'VALIDATION_FAILED',
      description: describe.validation,
    },
    ...(request.body
      ? ([
          {
            status: 400,
            code: 'INVALID_JSON',
            description: describe.invalidJson,
          },
          {
            status: 413,
            code: 'PAYLOAD_TOO_LARGE',
            description: describe.tooLarge,
          },
          {
            status: 415,
            code: 'UNSUPPORTED_MEDIA_TYPE',
            description: describe.mediaType,
          },
        ] as const)
      : []),
    ...(contract.idempotent
      ? ([
          {
            status: 400,
            code: 'IDEMPOTENCY_KEY_REQUIRED',
            description: describe.keyRequired,
          },
          {
            status: 400,
            code: 'IDEMPOTENCY_KEY_INVALID',
            description: describe.keyInvalid,
          },
          {
            status: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            description: describe.keyConflict,
          },
          {
            status: 409,
            code: 'IDEMPOTENCY_IN_PROGRESS',
            description: describe.keyInProgress,
          },
        ] as const)
      : []),
    contract.method !== 'GET' &&
      contract.auth !== 'cron' &&
      contract.transaction !== 'own' &&
      usesDatabase && {
        status: 409,
        code: 'RECORD_BUSY',
        description: describe.busy,
      },
    // Only a route that names a resource has a check that can say so
    contract.resource !== null && {
      status: 409,
      code: 'IDEMPOTENCY_RESOURCE_CLOSED',
      description: describe.keyClosed,
    },
    ...(contract.stepUp
      ? ([
          {
            status: 403,
            code: 'STEP_UP_REQUIRED',
            description: describe.stepUpRequired,
          },
          {
            status: 400,
            code: 'STEP_UP_NOT_SUPPORTED',
            description: describe.stepUpNotSupported,
          },
          {
            status: 503,
            code: 'STEP_UP_UNAVAILABLE',
            description: describe.stepUpUnavailable,
          },
        ] as const)
      : []),
    ...(contract.problems ?? []),
    // The public demo's limits, which apply in demo mode only
    ...demoProblemsOf(contract),
    usesDatabase && {
      status: 503,
      code: 'DATABASE_NOT_CONFIGURED',
      description: describe.noDatabase,
    },
    usesDatabase && {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      description: describe.unavailable,
    },
    session && {
      status: 503,
      code: 'AUTH_NOT_CONFIGURED',
      description: describe.noAuth,
    },
    { status: 500, code: 'INTERNAL_ERROR', description: describe.internal },
  ]

  const seen = new Set<string>()
  return problems
    .filter((problem): problem is RouteProblem => problem !== false)
    .filter(({ status, code }) => {
      const key = `${status}:${code}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.status - b.status)
}
