import 'server-only'

import type { StepUpScope } from '~domain/step-up/policy'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { isOpsPath } from '~server/http/contract'

/** The permission that opens the console: only staff hold it. */
const CONSOLE = 'ops:console:access'

/**
 * Whose action a code check was: staff's when the scope guards only
 * routes of the console and the caller can open the console, a
 * customer's otherwise.
 *
 * Both halves are needed. The route that checks a code serves both
 * sides and takes any scope from anyone signed in, so the scope alone
 * would file a customer who named a console scope as staff, in a log
 * that cannot be edited. And staff changing their own security
 * settings act as the account's holder, not as staff.
 *
 * Which routes ask for a scope is read from the generated list of
 * routes that need a grant, so a new scope is on the right side
 * without a second list.
 */
export function stepUpActorType(
  scope: StepUpScope,
  permissions: readonly string[]
): 'operator' | 'user' {
  if (!permissions.includes(CONSOLE)) return 'user'
  const paths = Object.entries(stepUpRoutes)
    .filter(([, methods]) =>
      (Object.values(methods) as StepUpScope[]).includes(scope)
    )
    .map(([path]) => path)
  return paths.length > 0 && paths.every(isOpsPath) ? 'operator' : 'user'
}
