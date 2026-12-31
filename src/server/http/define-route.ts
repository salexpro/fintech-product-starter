import 'server-only'

import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { AuditEntry } from '~domain/audit/types'
import { requestHash } from '~domain/idempotency/hash'
import { IDEMPOTENCY_ERROR_CODES } from '~domain/idempotency/outcome'
import { isIdempotencyKey } from '~domain/idempotency/key'
import { ledgerAheadMessage } from '~domain/ledger/words'
import { freeFrom } from '~domain/limits/copy'
import { ROOM_ERROR_CODES } from '~domain/limits/room'
import type { Json } from '~domain/shared/json'
import { STEP_UP_SCOPE_LABELS } from '~domain/step-up/policy'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { API_ERROR_CODES } from '~lib/api/problem'
import { EnvError } from '~lib/env'
import { siteConfig } from '~lib/site'
import { writeAudit, type AuditRow } from '~server/audit/write'
import {
  AuthNotConfiguredError,
  type AuthAdapter,
  type AuthSession,
  type CredentialKind,
} from '~server/auth/adapter'
import {
  requireStepUp,
  StepUpNotSupportedError,
  StepUpRequiredError,
  StepUpUnavailableError,
} from '~server/auth/step-up-guard'
import { accessOf } from '~server/authz/roles'
import { describeError, stackFrames } from '~server/describe-error'
import {
  authenticateApiKey,
  type ApiKeyCaller,
} from '~server/integrations/api-keys'
import { capLockWaits, withTx, type Executor, type Tx } from '~server/db/client'
import {
  countsAsDemoWrite,
  demoBodyRefusal,
  spendDemoWriteBudget,
} from '~server/demo/limits'
import { journeyRecordOf, recordJourney } from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import { demoPersonRefusal } from '~server/demo/persona-guard'
import {
  isDatabaseUnavailable,
  isLockTimeout,
  isIdempotencyKeyViolation,
} from '~server/db/errors'
import {
  IdempotencyRecordLostError,
  runIdempotent,
} from '~server/idempotency/store'
import {
  JournalNotNewError,
  LedgerAheadError,
  LedgerOutcomeUnknownError,
  LedgerUnreachableError,
} from '~server/ledger/errors'
import { recoveryHoldOfUser } from '~server/recovery/hold'

import {
  ContractError,
  isClosedInStaffHold,
  isOpsPath,
  type RouteContract,
} from './contract'
import { assertCronCaller } from './cron-auth'
import { ApiProblem, notSignedIn, problemResponse } from './problem'
import { readBodyText } from './read-body'
import { readWithContract } from './read-request'
import { clientAddressKey, hitRateLimit } from './rate-limit'
import { getRouteRuntime } from './runtime'

/**
 * Every API route is built here, from a contract and a handler:
 *
 *   export const POST = defineRoute(assignRolesContract)(async (input) => {
 *     ...
 *     return { status: 200, body: { ... } }
 *   })
 *
 * The contract says what the route needs, and this function enforces
 * it, in one order for every route:
 *
 *   1. auth          a session, the caller's roles, the permission, and
 *                    for a write of the console that the caller did not
 *                    just get back into their account. Or, for a cron
 *                    route, the scheduler's secret, and for a partner
 *                    route, an API key and its scope
 *   2. rate limit    per caller and operation: per person, or per
 *                    session in demo mode. In demo mode a write also
 *                    spends the demo's budgets per address, session
 *                    and person (src/server/demo/limits.ts)
 *   3. the request   path, query and body against the contract, and in
 *                    demo mode against the demo's caps and what makes
 *                    a demo person (src/server/demo/persona-guard.ts)
 *   4. replay        a finished request under the same key is answered
 *                    from its record, and nothing below runs
 *   5. step-up       a server-side grant for the scope, and for this very
 *                    request where the scope covers one, spent in the
 *                    transaction of the write
 *   6. the run       the idempotency record, the handler's writes and
 *                    its audit rows commit together or not at all. In
 *                    demo mode, so does the journey of the record a
 *                    customer write made (src/server/demo/journeys.ts)
 *
 * Replay comes before step-up on purpose. A retry of a request that
 * already succeeded gets its stored answer, even though the grant that
 * let it through has been spent or has expired since.
 *
 * A handler never sees a request that failed a check, so it holds no
 * access logic of its own. Errors leave as problem documents with a
 * stable `code`.
 */

/** Marks a function as built by defineRoute. The contract tests read it. */
export const ROUTE_CONTRACT = Symbol.for('acme.route.contract')

interface StoredResource {
  type: string
  id: string
}

const MAX_BODY_BYTES = 64 * 1024

type Parsed<Schema> = Schema extends z.ZodType ? z.output<Schema> : undefined

/**
 * The record a handler made, for a route whose contract names a
 * resource. It is stored with the idempotency record, and a replay asks
 * the route's check about it. A route without a resource returns none.
 */
type ResourceOf<Contract extends RouteContract> =
  Contract['resource'] extends string
    ? { resource: { type: Contract['resource']; id: string } }
    : { resource?: never }

/** Fields that are in the first answer and kept nowhere, by name. */
type ShownOnce = Record<string, string | readonly string[]>

/** What a successful handler returns: one of the contract's responses. */
export type RouteResult<Contract extends RouteContract> = {
  [Status in keyof Contract['responses'] & number]: {
    status: Status
    body: z.input<Contract['responses'][Status]['body']>
    headers?: Record<string, string>
    /**
     * Fields of the body that are sent in this answer and kept nowhere,
     * such as a new secret. The body holds each as null, and that is
     * what the idempotency record stores and a replay answers with.
     */
    once?: ShownOnce
  } & ResourceOf<Contract>
}[keyof Contract['responses'] & number]

/** What a route gives defineRoute besides its contract. */
export interface RouteOptions {
  /**
   * Whether a record this route made has since failed or been
   * cancelled. Asked on a replay, in the replay's transaction, with the
   * id the handler returned. True turns the replay into a 409, so an
   * old "created" is never sent for something that did not happen.
   */
  isResourceClosed: (tx: Tx, resourceId: string) => Promise<boolean>
}

/** Required for a contract that names a resource, absent otherwise. */
type OptionsFor<Contract extends RouteContract> =
  Contract['resource'] extends string ? [options: RouteOptions] : []

export interface RouteInput<Contract extends RouteContract> {
  request: Request
  requestId: string
  now: Date
  /** The caller. Null on a public route and on a cron route. */
  session: Contract['auth'] extends 'session' ? AuthSession : AuthSession | null
  /** What the caller authenticated with. */
  credentialKind: CredentialKind
  /** The key of a partner route. Null on every other route. */
  apiKey: Contract['auth'] extends 'api_key' ? ApiKeyCaller : null
  roles: Role[]
  permissions: Permission[]
  /** The identity provider, for the few routes that are about it. */
  auth: AuthAdapter
  /** `off` while the step-up kill switch is on. */
  stepUpEnforcement: 'on' | 'off'
  params: Parsed<Contract['request']['params']>
  query: Parsed<Contract['request']['query']>
  body: Parsed<Contract['request']['body']>
  /** False when this deployment has no database. Public routes only. */
  databaseConfigured: boolean
  /**
   * The database. For a write it is the route's transaction: everything
   * written through it commits with the idempotency record and the
   * step-up grant, or not at all. A cron route is the exception, and so
   * is one whose contract says `transaction: 'own'`. They get the pool,
   * because the work they start runs in transactions of its own.
   *
   * On a deployment without a database, reading this throws. Only a
   * public route can get that far, and it checks `databaseConfigured`
   * first.
   */
  db: Executor
  /** Adds an audit row from this caller, in the same transaction. */
  audit(entry: RouteAuditEntry): Promise<AuditRow>
  /**
   * Adds an audit row at once, outside the transaction. For recording a
   * refusal: the row has to survive the rollback the refusal causes.
   */
  auditNow(entry: RouteAuditEntry): Promise<AuditRow>
}

/**
 * An audit entry without the parts the route fills in. `as` says which
 * side the signed-in caller acted on, for the rare route that serves
 * both and cannot tell from its own path: the one that checks a code.
 */
export type RouteAuditEntry = Omit<
  AuditEntry,
  'actor' | 'trigger' | 'requestId'
> & { as?: 'user' | 'operator' }

export type RouteHandler<Contract extends RouteContract> = (
  input: RouteInput<Contract>
) => Promise<RouteResult<Contract>>

/** What Next.js passes a route handler as its second argument. */
export interface RouteContext {
  params: Promise<Record<string, string | string[] | undefined>>
}

export interface DefinedRoute<Contract extends RouteContract> {
  (request: Request, context: RouteContext): Promise<Response>
  readonly [ROUTE_CONTRACT]: Contract
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.-]{8,64}$/

function requestIdOf(request: Request): string {
  const given = request.headers.get('x-request-id')
  return given && REQUEST_ID_PATTERN.test(given) ? given : crypto.randomUUID()
}

/** Refuses somebody whose roles do not hold the route's permission. */
function assertPermitted(
  { permission }: RouteContract,
  permissions: readonly Permission[]
): void {
  if (permission === null || permissions.includes(permission)) return
  throw new ApiProblem({
    status: 403,
    code: API_ERROR_CODES.forbidden,
    detail: 'Your role does not allow this.',
  })
}

/**
 * Refuses what a member of staff who got back into their own account a short
 * while ago may not do yet (isClosedInStaffHold).
 */
async function assertNotInStaffHold(
  contract: RouteContract,
  db: Executor,
  { user }: AuthSession,
  now: Date
): Promise<void> {
  if (!isClosedInStaffHold(contract)) return
  const until = await recoveryHoldOfUser(db, user.id, now)
  if (!until) return
  throw new ApiProblem({
    status: 403,
    code: ROOM_ERROR_CODES.recovery_hold,
    detail: `You got back into your account a short while ago. Until ${freeFrom(until, until, 'UTC')} you can look at everything here and freeze an account. Somebody else has to do the rest.`,
  })
}

/**
 * Refuses a write that a browser sent from another site. The session
 * cookie is SameSite=Lax, which stops most of these already, but not a
 * request from a sibling subdomain. A client that is not a browser
 * sends neither header and is let through: it has no cookie to abuse.
 */
function assertSameSite(request: Request) {
  const fetchSite = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  const crossSite =
    fetchSite !== null
      ? fetchSite !== 'same-origin' && fetchSite !== 'none'
      : origin !== null &&
        origin !== new URL(request.url).origin &&
        origin !== new URL(siteConfig.url).origin
  if (crossSite) {
    throw new ApiProblem({
      status: 403,
      code: API_ERROR_CODES.cross_site_request,
      detail: 'This request came from another site.',
    })
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim()
  if (type !== 'application/json') {
    throw new ApiProblem({
      status: 415,
      code: API_ERROR_CODES.unsupported_media_type,
      detail: 'Send the body as application/json.',
    })
  }
  const tooLarge = new ApiProblem({
    status: 413,
    code: API_ERROR_CODES.payload_too_large,
    detail: 'The request body is too large.',
  })
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    throw tooLarge
  }
  // Counted as it arrives: a chunked body sends no length, and reading
  // it whole first would hold any amount of it in memory
  const text = await readBodyText(request, MAX_BODY_BYTES)
  if (text === null) throw tooLarge
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiProblem({
      status: 400,
      code: API_ERROR_CODES.invalid_json,
      detail: 'The request body is not valid JSON.',
    })
  }
}

async function readInput(
  contract: RouteContract,
  request: Request,
  context: RouteContext | undefined
) {
  const { params, body } = contract.request
  return readWithContract(contract, {
    params: params ? await context?.params : undefined,
    query: Object.fromEntries(new URL(request.url).searchParams),
    body: body ? await readJsonBody(request) : undefined,
  })
}

function jsonResponse(
  status: number,
  body: unknown,
  requestId: string,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'cache-control': 'no-store',
      ...headers,
      'content-type': 'application/json',
      'x-request-id': requestId,
    },
  })
}

/** One line for each request that failed on our side, with its request id. */
const log = (
  event: 'api.error' | 'api.unavailable' | 'api.busy',
  error: unknown,
  { operationId }: RouteContract,
  requestId: string
) =>
  console.error(
    JSON.stringify({
      event,
      operationId,
      requestId,
      error: describeError(error),
      stack: stackFrames(error),
    })
  )

function errorResponse(
  error: unknown,
  contract: RouteContract,
  requestId: string
): Response {
  const respond = (init: ConstructorParameters<typeof ApiProblem>[0]) =>
    problemResponse(init, { requestId })

  if (error instanceof ApiProblem) return respond(error)

  if (error instanceof StepUpRequiredError) {
    return respond({
      status: 403,
      code: error.code,
      scope: error.scope,
      detail: `Verify it is you to ${STEP_UP_SCOPE_LABELS[error.scope]}.`,
    })
  }
  if (error instanceof StepUpNotSupportedError) {
    return respond({
      status: 400,
      code: error.code,
      scope: error.scope,
      detail:
        'This action needs a person to verify, and this credential cannot show a prompt.',
    })
  }
  if (error instanceof StepUpUnavailableError) {
    return respond({
      status: 503,
      code: error.code,
      scope: error.scope,
      detail: 'Verification could not be checked. Nothing was changed.',
      retryAfterSeconds: 5,
    })
  }
  if (error instanceof AuthNotConfiguredError) {
    return respond({
      status: 503,
      code: API_ERROR_CODES.auth_not_configured,
      detail: 'Sign-in is not set up on this deployment.',
    })
  }
  if (error instanceof EnvError) {
    return respond({
      status: 503,
      code: API_ERROR_CODES.database_not_configured,
      detail: 'This deployment has no database yet.',
    })
  }
  // After a write with no answer the client sends it again with the same
  // key, and the ledger finds what is there
  if (
    error instanceof IdempotencyRecordLostError ||
    error instanceof LedgerUnreachableError ||
    error instanceof LedgerOutcomeUnknownError ||
    isDatabaseUnavailable(error)
  ) {
    // Nobody hears of it otherwise: the client only tries again
    log('api.unavailable', error, contract, requestId)
    return respond({
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      detail: 'The service is not available right now. Try again shortly.',
      retryAfterSeconds: 5,
    })
  }

  // The record this request creates holds its key under a unique index,
  // and the key is already there: the same request came before, and its
  // idempotency record has since been purged. The work rolled back.
  // The key is spent, as for any other reuse (ADR 0005, layer 3). So it is
  // when the ledger holds the lock of that request and no record does.
  if (
    contract.idempotent &&
    (isIdempotencyKeyViolation(error) || error instanceof JournalNotNewError)
  ) {
    return respond({
      status: 409,
      code: IDEMPOTENCY_ERROR_CODES.conflict,
      detail:
        'This idempotency key was used before, and its answer is no longer kept. Use a new key.',
    })
  }

  // Nothing was committed, so the same request can go again as it is
  if (isLockTimeout(error)) {
    log('api.busy', error, contract, requestId)
    return respond({
      status: 409,
      code: API_ERROR_CODES.record_busy,
      detail:
        'Something else is changing this account right now. Nothing was done. Try again in a moment.',
      retryAfterSeconds: 2,
    })
  }

  // Said to staff alone, by the routes that list it. A customer's request is
  // about a record of its own, so there it would be a bug, as below
  const tellsAhead = contract.problems?.some(
    ({ code }) => code === API_ERROR_CODES.ledger_ahead
  )
  if (tellsAhead && error instanceof LedgerAheadError) {
    return respond({
      status: 409,
      code: API_ERROR_CODES.ledger_ahead,
      detail: ledgerAheadMessage(error.moved),
    })
  }

  // Anything else is a bug. The client gets no detail; the log does.
  log('api.error', error, contract, requestId)
  return respond({
    status: 500,
    code: API_ERROR_CODES.internal_error,
    detail: 'Something went wrong on our side.',
  })
}

export function defineRoute<const Contract extends RouteContract>(
  contract: Contract,
  ...options: OptionsFor<Contract>
): (handler: RouteHandler<Contract>) => DefinedRoute<Contract> {
  const [routeOptions] = options as [RouteOptions?]
  // The types ask for the check. This is for a caller that got past them.
  if (contract.resource !== null && !routeOptions?.isResourceClosed) {
    throw new ContractError(
      `${contract.operationId}: a route with a resource needs isResourceClosed`
    )
  }
  // Two calls on purpose. TypeScript settles the contract's type in the
  // first, so the handler in the second is checked against the exact
  // responses: `status: 200` stays 200 and a wrong body is an error.
  return (handler) => buildRoute(contract, handler, routeOptions)
}

function buildRoute<Contract extends RouteContract>(
  contract: Contract,
  handler: RouteHandler<Contract>,
  options: RouteOptions | undefined
): DefinedRoute<Contract> {
  const stepUpGuard = contract.stepUp ? requireStepUp(contract.stepUp) : null
  const isWrite = contract.method !== 'GET'
  const isCron = contract.auth === 'cron'
  const isKeyed = contract.auth === 'api_key'
  const needsDatabase =
    contract.auth === 'session' ||
    isCron ||
    isKeyed ||
    contract.rateLimit !== null ||
    contract.idempotent
  const opsRoute = isOpsPath(contract.path)
  const actorType = opsRoute ? 'operator' : 'user'
  const demoWrite = countsAsDemoWrite(contract)

  async function run(
    request: Request,
    context: RouteContext | undefined,
    requestId: string,
    demo: boolean
  ): Promise<Response> {
    const runtime = getRouteRuntime()
    const now = runtime.now()

    if (needsDatabase && !runtime.databaseConfigured) {
      throw new ApiProblem({
        status: 503,
        code: API_ERROR_CODES.database_not_configured,
        detail: 'This deployment has no database yet.',
      })
    }

    // 1. Auth
    let session: AuthSession | null = null
    let credentialKind: CredentialKind = 'session'
    let apiKey: ApiKeyCaller | null = null
    let roles: Role[] = []
    let permissions: Permission[] = []
    if (contract.auth === 'session') {
      if (isWrite) assertSameSite(request)
      session = await runtime.auth.getSession(request.headers)
      if (!session) throw notSignedIn()
      credentialKind = runtime.auth.credentialKind(session)
      // The ops console is for people. A machine credential, such as an
      // API key from a later adapter, is refused whatever its roles.
      if (opsRoute && credentialKind !== 'session') {
        throw new ApiProblem({
          status: 403,
          code: API_ERROR_CODES.ops_session_required,
          detail: 'The ops console takes a person signed in, not an API key.',
        })
      }
      ;({ roles, permissions } = await accessOf(runtime.db, session.user.id))
      assertPermitted(contract, permissions)
      await assertNotInStaffHold(contract, runtime.db, session, now)
    } else if (isCron) {
      // A scheduler, not a person: no session, no roles, and no
      // same-site check, which is about cookies (see cron-auth.ts)
      assertCronCaller(request, runtime.cronSecret)
    } else if (isKeyed) {
      // Another system: its key and nothing else. A session cookie sent
      // along is not read, so a person's session never opens this.
      apiKey = await authenticateApiKey(runtime.db, request.headers, now)
      credentialKind = 'api_key'
      if (!contract.keyScope || !apiKey.scopes.includes(contract.keyScope)) {
        throw new ApiProblem({
          status: 403,
          code: API_ERROR_CODES.forbidden,
          detail: `This API key does not hold the scope ${contract.keyScope}.`,
        })
      }
    }

    // 2. Rate limit
    if (contract.rateLimit) {
      // Every scheduler shares one count per operation. It comes after
      // the secret was checked, so a stranger cannot use it up.
      // In the demo many visitors sign in as one persona, each with a
      // session of their own: counted by session, one of them cannot
      // use up a route for the others. An address is read as the
      // demo's budgets read it: an IPv6 block counts as one.
      const caller = apiKey
        ? `key:${apiKey.id}`
        : session
          ? demo
            ? `session:${session.id}`
            : `user:${session.user.id}`
          : isCron
            ? 'cron'
            : `ip:${clientAddressKey(request.headers)}`
      const limit = await hitRateLimit(runtime.db, {
        key: `${contract.operationId}:${caller}`,
        rule: contract.rateLimit,
        now,
      })
      if (!limit.allowed) {
        throw new ApiProblem({
          status: 429,
          code: API_ERROR_CODES.rate_limited,
          detail: 'Too many requests. Wait a moment and try again.',
          retryAfterSeconds: limit.retryAfterSeconds,
        })
      }
    }
    // The demo's write budget, on top of the route's own limit. Reads
    // and the schedulers are never counted.
    if (demo && demoWrite) {
      await spendDemoWriteBudget(runtime.db, {
        headers: request.headers,
        session,
        now,
      })
    }

    // 3. The request
    const input = await readInput(contract, request, context)
    // A body can take minutes to come. A session that has ended meanwhile, as
    // it does when the owner gets back into the account, does nothing more
    if (session && contract.request.body) {
      const isThere = await runtime.auth.getSession(request.headers)
      if (!isThere) throw notSignedIn()
    }
    if (demo && demoWrite) {
      const refusal =
        demoBodyRefusal(contract.operationId, input.body) ??
        (await demoPersonRefusal({
          operationId: contract.operationId,
          params: input.params,
          body: input.body,
          session,
          db: runtime.db,
        }))
      if (refusal) throw refusal
    }

    /** Steps 5 and 6: the guard, then the handler, on one executor. */
    const work = async (tx: Tx | null) => {
      if (tx) await capLockWaits(tx)
      if (stepUpGuard) {
        // Closed by construction, and closed again here: without a
        // session and a transaction there is nothing to check a grant
        // against, so the request stops.
        if (!tx || !session) {
          throw new Error('A step-up route ran without a transaction')
        }
        await stepUpGuard({
          tx,
          session,
          credentialKind,
          actorType,
          enforcement: runtime.stepUpEnforcement,
          // What the handler gets, so a code is for what will be done
          request: { operationId: contract.operationId, ...input },
          requestId,
          now,
        })
      }
      const executor = (): Executor => tx ?? runtime.db
      // Both are asked again where the change is made: while a body was
      // coming, somebody can have taken their roles, or the hold began
      if (session) {
        if (contract.permission && contract.request.body) {
          ;({ roles, permissions } = await accessOf(
            executor(),
            session.user.id
          ))
          assertPermitted(contract, permissions)
        }
        await assertNotInStaffHold(contract, executor(), session, now)
      }
      // What a scheduled run writes is the platform's own doing
      const auditBase = isCron
        ? ({
            actor: { type: 'system' },
            trigger: 'schedule',
            requestId,
          } as const)
        : apiKey
          ? ({
              actor: { type: 'api_key', id: apiKey.id },
              trigger: 'api',
              requestId,
            } as const)
          : ({
              actor: { type: actorType, id: session?.user.id },
              trigger: 'api',
              requestId,
            } as const)
      // The side a handler names counts only for a person who signed
      // in: a key and a scheduled run are never a customer or staff
      const auditEntryOf = ({ as, ...entry }: RouteAuditEntry) => ({
        ...entry,
        ...auditBase,
        ...(as && session && !isCron && !apiKey
          ? { actor: { type: as, id: session.user.id } }
          : {}),
      })
      const result = await handler({
        request,
        requestId,
        now,
        session: session as RouteInput<Contract>['session'],
        credentialKind,
        apiKey: apiKey as RouteInput<Contract>['apiKey'],
        roles,
        permissions,
        // Read on use, like `db` below
        get auth() {
          return runtime.auth
        },
        stepUpEnforcement: runtime.stepUpEnforcement,
        params: input.params as RouteInput<Contract>['params'],
        query: input.query as RouteInput<Contract>['query'],
        body: input.body as RouteInput<Contract>['body'],
        databaseConfigured: runtime.databaseConfigured,
        // Read on use: a public route on a deployment without a
        // database must be able to answer without touching it. A
        // handler for such a route checks `databaseConfigured` before
        // it reads `db`, which also means before it destructures it.
        get db() {
          return executor()
        },
        audit: (entry) => writeAudit(executor(), auditEntryOf(entry)),
        auditNow: (entry) =>
          writeAudit(runtime.immediateDb, auditEntryOf(entry)),
      })
      // The handler's answer is checked against the contract too, and
      // anything the schema does not list is dropped on the way out
      const body: unknown = contract.responses[result.status].body.parse(
        result.body
      )
      // The types already ask for this. A handler that got past them
      // would store nothing for the replay check to ask about.
      const { resource } = result as { resource?: StoredResource }
      if (contract.resource !== null && resource?.type !== contract.resource) {
        throw new Error(
          `${contract.operationId} has to return the ${contract.resource} it made`
        )
      }
      // In the demo, what a customer write made belongs to the tour of
      // the browser that made it (src/server/demo/journeys.ts)
      const journeyRecord = resource ? journeyRecordOf(resource) : null
      if (demo && !opsRoute && tx && journeyRecord) {
        await recordJourney(tx, request, journeyRecord)
      }
      const { once } = result as { once?: ShownOnce }
      if (once) shownOnce = { status: result.status, fields: once }
      return { ...result, body, resource }
    }

    // What the first answer adds to the body it stores (RouteResult.once)
    let shownOnce: { status: number; fields: ShownOnce } | null = null
    const withOnce = (status: number, body: unknown): unknown => {
      if (!shownOnce || typeof body !== 'object' || body === null) return body
      return contract.responses[status].body.parse({
        ...body,
        ...shownOnce.fields,
      })
    }

    // 4 to 6, for a route that takes an idempotency key
    if (contract.idempotent && session) {
      const key = request.headers.get(IDEMPOTENCY_KEY_HEADER)
      if (!key) {
        throw new ApiProblem({
          status: 400,
          code: API_ERROR_CODES.idempotency_key_required,
          detail: `Send an ${IDEMPOTENCY_KEY_HEADER} header with a UUID you made for this request.`,
        })
      }
      if (!isIdempotencyKey(key)) {
        throw new ApiProblem({
          status: 400,
          code: API_ERROR_CODES.idempotency_key_invalid,
          detail: `${IDEMPOTENCY_KEY_HEADER} must be a version 4 or version 7 UUID.`,
        })
      }

      const outcome = await runIdempotent(
        {
          db: runtime.db,
          namespace: contract.operationId,
          principalId: session.user.id,
          key,
          requestHash: requestHash({
            method: contract.method,
            path: new URL(request.url).pathname,
            body: { query: input.query ?? null, body: input.body ?? null },
          }),
          now: () => now,
          // Only this route's own kind of record, with this route's check
          isResourceClosed: options
            ? (tx, type, id) =>
                type === contract.resource
                  ? options.isResourceClosed(tx, id)
                  : Promise.resolve(false)
            : undefined,
        },
        async (tx) => {
          const result = await work(tx)
          return {
            status: result.status,
            body: result.body as Json,
            ...(result.resource
              ? {
                  resourceType: result.resource.type,
                  resourceId: result.resource.id,
                }
              : {}),
          }
        }
      )

      switch (outcome.outcome) {
        case 'execute':
          return jsonResponse(
            outcome.response.status,
            withOnce(outcome.response.status, outcome.response.body),
            requestId
          )
        case 'replay':
          return jsonResponse(
            outcome.response.status,
            outcome.response.body,
            requestId,
            { 'idempotent-replayed': 'true' }
          )
        case 'conflict':
          throw new ApiProblem({
            status: 409,
            code: outcome.code,
            detail:
              'This idempotency key was used for a different request. Use a new key.',
          })
        case 'in_progress':
          throw new ApiProblem({
            status: 409,
            code: outcome.code,
            detail:
              'The first request with this key is still running. Send it again shortly, with the same key.',
            retryAfterSeconds: outcome.retryAfterSeconds,
          })
        case 'resource_closed':
          throw new ApiProblem({
            status: 409,
            code: outcome.code,
            detail:
              'The result of this request has since failed or been cancelled. Start again with a new key.',
          })
      }
    }

    // 5 and 6, without a key. A write still gets one transaction. A
    // cron route gets none: background work opens and commits its own,
    // one per event, and must not be held inside another. Neither does a
    // route whose contract says that its work opens its own.
    const isHeld = isWrite && !isCron && contract.transaction !== 'own'
    const result =
      isHeld || stepUpGuard
        ? await withTx(runtime.db, (tx) => work(tx))
        : await work(null)
    return jsonResponse(
      result.status,
      withOnce(result.status, result.body),
      requestId,
      result.headers
    )
  }

  const route = async (
    request: Request,
    context: RouteContext
  ): Promise<Response> => {
    let requestId = requestIdOf(request)
    try {
      const demo = demoMode()
      // A request id the caller chose is kept in audit rows, which the
      // ops console shows. In the demo those are read by other
      // visitors, so the demo always makes its own.
      if (demo) requestId = crypto.randomUUID()
      return await run(request, context, requestId, demo)
    } catch (error) {
      return errorResponse(error, contract, requestId)
    }
  }

  return Object.assign(route, { [ROUTE_CONTRACT]: contract } as const)
}

/** The contract a route handler was built from, or null for any other function. */
export function contractOf(handler: unknown): RouteContract | null {
  if (typeof handler !== 'function') return null
  const contract = (handler as Partial<DefinedRoute<RouteContract>>)[
    ROUTE_CONTRACT
  ]
  return contract ?? null
}
