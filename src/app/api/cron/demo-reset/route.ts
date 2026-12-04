import { API_ERROR_CODES } from '~lib/api/problem'
import type { Db } from '~server/db/client'
import {
  NotDemoDatabaseError,
  OtherPeopleInDatabaseError,
} from '~server/demo/meta'
import { demoMode } from '~server/demo/mode'
import {
  builtAt,
  DemoModeOffError,
  DemoResetBusyError,
  resetDemo,
} from '~server/demo/reset'
import { StrangersInDatabaseError } from '~server/demo/strangers'
import type { RouteContract } from '~server/http/contract'
import {
  DEMO_RESET_MIN_AGE_HOURS,
  runCronDemoResetContract,
  runCronDemoResetGetContract,
} from '~server/http/contracts'
import {
  defineRoute,
  ROUTE_CONTRACT,
  type DefinedRoute,
} from '~server/http/define-route'
import { ApiProblem, problemResponse } from '~server/http/problem'

// A reset takes under a second next to its database, and makes about
// 2,400 round trips to it: a few seconds behind a pooler in the same
// region (docs/runbooks/demo-reset.md). Its transaction ends after 50
// seconds at most (DEMO_TRANSACTION_LIMITS), inside this.
export const maxDuration = 60

const notTheDemo = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  detail: 'There is no such route.',
} as const

/**
 * Outside demo mode the route does not exist: it answers 404 before
 * anything else, the secret and the database included, with the
 * caller's request id as defineRoute would keep it.
 */
function demoOnly<Contract extends RouteContract>(
  route: DefinedRoute<Contract>
): DefinedRoute<Contract> {
  const guarded = (request: Request, context: Parameters<typeof route>[1]) =>
    demoMode()
      ? route(request, context)
      : Promise.resolve(
          problemResponse(notTheDemo, { requestId: callerRequestId(request) })
        )
  return Object.assign(guarded, { [ROUTE_CONTRACT]: route[ROUTE_CONTRACT] })
}

/** The request id the caller sent, when it looks like one, or a new one. */
function callerRequestId(request: Request): string {
  const given = request.headers.get('x-request-id')
  return given && /^[A-Za-z0-9_.-]{8,64}$/.test(given)
    ? given
    : crypto.randomUUID()
}

const MIN_AGE_MS = DEMO_RESET_MIN_AGE_HOURS * 60 * 60 * 1000

/**
 * The nightly reset of the demo (src/server/demo/reset.ts). On a new
 * deployment's database, which is not marked yet and holds nobody but
 * the personas, the first call sets it up and builds its world. A
 * scheduled
 * call skips when the world is younger than DEMO_RESET_MIN_AGE_HOURS,
 * so the platform's cron and the fallback workflow can both call it on
 * the same night and only the first resets. `force` resets anyway.
 */
async function reset(input: { db: unknown; now: Date; force: boolean }) {
  try {
    // A cron route is handed the pool, not a transaction
    const result = await resetDemo(input.db as Db, input.now, {
      unlessBuiltWithinMs: input.force ? undefined : MIN_AGE_MS,
      // The route runs with the deployment's own AUTH_SECRET, the one
      // sign-in reads. Writing the personas' authenticators with it
      // repairs what a script with another secret may have broken, so
      // the route never refuses for that (see resetDemo)
      checkAuthenticators: false,
    })
    if (result.status === 'skipped') {
      return {
        status: 200 as const,
        body: {
          status: 'skipped' as const,
          epoch: result.meta.epoch,
          builtAt: result.builtAt.toISOString(),
          durationMs: null,
          detail: `Skipped: the world was built less than ${DEMO_RESET_MIN_AGE_HOURS} hours ago. Send force=true to reset it anyway.`,
        },
      }
    }
    return {
      status: 200 as const,
      body: {
        status: result.status,
        epoch: result.meta.epoch,
        builtAt: builtAt(result.meta).toISOString(),
        durationMs: result.durationMs,
        detail:
          result.status === 'built'
            ? 'The database was set up as the demo, and its world built. This is world 1.'
            : `The demo was reset. This is world ${result.meta.epoch}.`,
      },
    }
  } catch (error) {
    if (error instanceof DemoModeOffError) throw new ApiProblem(notTheDemo)
    if (error instanceof DemoResetBusyError) {
      throw new ApiProblem({
        status: 409,
        code: API_ERROR_CODES.demo_reset_running,
        detail: error.message,
      })
    }
    if (
      error instanceof OtherPeopleInDatabaseError ||
      error instanceof StrangersInDatabaseError ||
      error instanceof NotDemoDatabaseError
    ) {
      throw new ApiProblem({
        status: 409,
        code: API_ERROR_CODES.demo_database_not_marked,
        detail: error.message,
      })
    }
    throw error
  }
}

export const POST = demoOnly(
  defineRoute(runCronDemoResetContract)(({ db, now, query }) =>
    reset({ db, now, force: query.force === 'true' })
  )
)

// The platform's own scheduler calls its cron jobs with GET (vercel.json)
export const GET = demoOnly(
  defineRoute(runCronDemoResetGetContract)(({ db, now }) =>
    reset({ db, now, force: false })
  )
)
