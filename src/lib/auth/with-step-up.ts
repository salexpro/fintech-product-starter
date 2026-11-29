import type { StepUpScope } from '~domain/step-up/policy'
import { stepUpScopeOf } from '~lib/api/errors'
import { operations, type OperationId } from '~lib/api/operations.gen'
import { stepUpRoutes, type StepUpRoute } from '~lib/api/step-up-routes.gen'

import { stepUpStore, type StepUpStore } from './step-up-store'
import {
  getStepUpUi,
  StepUpCancelledError,
  type StepUpOutcome,
  type StepUpUi,
} from './step-up-ui'

export interface StepUpDeps {
  /** Defaults to the prompt mounted on the page. */
  ui?: StepUpUi
  /** Defaults to the store of this tab. */
  store?: StepUpStore
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

/**
 * The scope a route needs, from the generated allowlist. The path has
 * to be one of the routes that ask for step-up, so a typo, or a route
 * that lost its guard, does not compile.
 */
export function stepUpScopeFor<Route extends StepUpRoute>(
  route: Route,
  method: keyof (typeof stepUpRoutes)[Route] & Method
): StepUpScope {
  return stepUpRoutes[route][method] as StepUpScope
}

/** The scope an operation needs, or null when it needs none. */
export function stepUpScopeOfOperation(
  operationId: OperationId
): StepUpScope | null {
  return operations[operationId].stepUp
}

async function promptFor(
  scope: StepUpScope,
  { ui, store = stepUpStore }: StepUpDeps
): Promise<StepUpOutcome> {
  const outcome = await store.promptOnce(scope, () =>
    (ui ?? getStepUpUi()).prompt({ scope })
  )
  if (outcome.status === 'verified') store.remember(outcome.grant)
  return outcome
}

/**
 * Asks the person to verify for `scope` unless this tab already knows
 * of a live grant. For flows that would rather ask before sending than
 * be told to. Throws StepUpCancelledError when the person closes the
 * prompt.
 */
export async function ensureStepUp(
  scope: StepUpScope,
  deps: StepUpDeps = {}
): Promise<void> {
  const store = deps.store ?? stepUpStore
  if (store.has(scope)) return
  const outcome = await promptFor(scope, deps)
  if (outcome.status !== 'verified') throw new StepUpCancelledError(scope)
}

/**
 * Sends a step-up protected request, and handles the server asking for
 * verification:
 *
 * 1. `send` runs. If it works, or fails for another reason, that is the
 *    result.
 * 2. If the server answers STEP_UP_REQUIRED for `scope`, the person is
 *    prompted.
 * 3. After a successful verification `send` runs once more. Whatever it
 *    does then is the result: there is no second prompt and no loop.
 *
 * `send` must send the same request both times, with the same
 * Idempotency-Key, so the retry is the same request to the server. Wrap
 * it in sendWithIdempotencyKey, which picks the key once for both.
 *
 * The scope comes from the caller, not from the response. A challenge
 * for any other scope is not followed: only a route this build knows to
 * be protected can make the app ask for a code.
 */
export async function withStepUp<Result>(
  send: () => Promise<Result>,
  options: { scope: StepUpScope } & StepUpDeps
): Promise<Result> {
  const { scope } = options
  const store = options.store ?? stepUpStore

  try {
    const result = await send()
    store.spent(scope)
    return result
  } catch (error) {
    if (stepUpScopeOf(error) !== scope) throw error

    // Whatever this tab believed, the server has no grant
    store.forget(scope)
    const outcome = await promptFor(scope, options)
    if (outcome.status !== 'verified') throw new StepUpCancelledError(scope)

    const result = await send()
    store.spent(scope)
    return result
  }
}
