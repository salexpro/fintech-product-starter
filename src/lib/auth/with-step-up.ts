import { coversOneRequest, type StepUpScope } from '~domain/step-up/policy'
import { isApiError, stepUpScopeOf } from '~lib/api/errors'
import { operations, type OperationId } from '~lib/api/operations.gen'
import { stepUpRoutes, type StepUpRoute } from '~lib/api/step-up-routes.gen'

import { stepUpStore, type StepUpStore } from './step-up-store'
import {
  getStepUpUi,
  StepUpCancelledError,
  type StepUpApproval,
  type StepUpChallenge,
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
  challenge: StepUpChallenge,
  { ui, store = stepUpStore }: StepUpDeps
): Promise<StepUpOutcome> {
  const outcome = await store.promptOnce(challenge, () =>
    (ui ?? getStepUpUi()).prompt(challenge)
  )
  if (outcome.status === 'verified') {
    store.remember(outcome.grant, challenge.request)
  }
  return outcome
}

/** What a code is asked for, besides its scope. */
export type StepUpSubject = Omit<StepUpChallenge, 'scope'>

/**
 * Asks the person to verify unless this tab already knows of a live
 * grant. For flows that would rather ask before sending than be told to.
 * Throws StepUpCancelledError when the person closes the prompt.
 *
 * Where the scope covers one request, `request` says which. Without it
 * there is nothing to ask a code for yet, so this returns at once: the
 * request goes out, the server turns it away, and withStepUp asks then.
 */
export async function ensureStepUp(
  scope: StepUpScope,
  { request, approval, ...deps }: StepUpDeps & StepUpSubject = {}
): Promise<void> {
  if (coversOneRequest(scope) && !request) return
  const store = deps.store ?? stepUpStore
  if (store.has(scope, request)) return
  const outcome = await promptFor({ scope, request, approval }, deps)
  if (outcome.status !== 'verified') throw new StepUpCancelledError(scope)
}

const approvals = new WeakMap<object, StepUpApproval>()

/**
 * Puts words to the code a request may be asked for: `approval` is what
 * the prompt shows above it. For a caller that hands its request to
 * something else that sends it, such as an action of the ops console. One
 * that calls withStepUp itself gives it the words.
 */
export async function approving<Result>(
  approval: StepUpApproval,
  sent: Promise<Result>
): Promise<Result> {
  try {
    return await sent
  } catch (error) {
    if (isApiError(error)) approvals.set(error, approval)
    throw error
  }
}

/**
 * Sends a step-up protected request, and handles the server asking for
 * verification:
 *
 * 1. `send` runs. If it works, or fails for another reason, that is the
 *    result.
 * 2. If the server answers STEP_UP_REQUIRED for `scope`, the person is
 *    prompted. Where the scope covers one request, the code is asked for
 *    the very request that was turned away, as the API client sent it.
 * 3. After a successful verification `send` runs once more. Whatever it
 *    does then is the result: there is no second prompt and no loop.
 *
 * `send` must send the same request both times, with the same
 * Idempotency-Key, so the retry is the same request to the server. Wrap
 * it in sendWithIdempotencyKey, which picks the key once for both. A send
 * that says something else the second time is turned away again: the code
 * was not for that.
 *
 * The scope comes from the caller, not from the response. A challenge
 * for any other scope is not followed: only a route this build knows to
 * be protected can make the app ask for a code.
 */
export async function withStepUp<Result>(
  send: () => Promise<Result>,
  options: { scope: StepUpScope; approval?: StepUpApproval } & StepUpDeps
): Promise<Result> {
  const { scope } = options
  const store = options.store ?? stepUpStore

  try {
    const result = await send()
    store.spent(scope)
    return result
  } catch (error) {
    if (!isApiError(error) || stepUpScopeOf(error) !== scope) throw error

    // Whatever this tab believed, the server has no grant
    store.forget(scope)
    const outcome = await promptFor(
      {
        scope,
        request: error.refusedRequest,
        approval: options.approval ?? approvals.get(error),
      },
      options
    )
    if (outcome.status !== 'verified') throw new StepUpCancelledError(scope)

    const result = await send()
    store.spent(scope)
    return result
  }
}
