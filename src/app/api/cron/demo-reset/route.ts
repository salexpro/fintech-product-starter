import { API_ERROR_CODES } from '~lib/api/problem'
import type { Db } from '~server/db/client'
import { NotDemoDatabaseError } from '~server/demo/meta'
import { demoMode } from '~server/demo/mode'
import { builtAt, DemoModeOffError, resetDemo } from '~server/demo/reset'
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
// region (docs/runbooks/demo-reset.md). This leaves room for a slow
// database and a cold start, as the other cron routes do.
export const maxDuration = 60

const notTheDemo = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  detail: 'There is no such route.',
} as const

/**
 * Outside demo mode the route does not exist: it answers 404 before
 * anything else, the secret and the database included.
 */
function demoOnly<Contract extends RouteContract>(
  route: DefinedRoute<Contract>
): DefinedRoute<Contract> {
  const guarded = (request: Request, context: Parameters<typeof route>[1]) =>
    demoMode()
      ? route(request, context)
      : Promise.resolve(problemResponse(notTheDemo))
  return Object.assign(guarded, { [ROUTE_CONTRACT]: route[ROUTE_CONTRACT] })
}

const MIN_AGE_MS = DEMO_RESET_MIN_AGE_HOURS * 60 * 60 * 1000

/**
 * The nightly reset of the demo (src/server/demo/reset.ts). A scheduled
 * call skips when the world is younger than DEMO_RESET_MIN_AGE_HOURS,
 * so the platform's cron and the fallback workflow can both call it on
 * the same night and only the first resets. `force` resets anyway.
 */
async function reset(input: { db: unknown; now: Date; force: boolean }) {
  try {
    // A cron route is handed the pool, not a transaction
    const result = await resetDemo(input.db as Db, input.now, {
      unlessBuiltWithinMs: input.force ? undefined : MIN_AGE_MS,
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
        status: 'reset' as const,
        epoch: result.meta.epoch,
        builtAt: builtAt(result.meta).toISOString(),
        durationMs: result.durationMs,
        detail: `The demo was reset. This is world ${result.meta.epoch}.`,
      },
    }
  } catch (error) {
    if (error instanceof DemoModeOffError) throw new ApiProblem(notTheDemo)
    if (error instanceof NotDemoDatabaseError) {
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
