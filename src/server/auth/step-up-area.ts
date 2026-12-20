import 'server-only'

import type { StepUpScope } from '~domain/step-up/policy'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { isOpsPath } from '~server/http/contract'

/**
 * Whose action a scope guards: staff's when every route that asks for
 * it is one of the console's, a customer's otherwise. It is read from
 * the list of routes that need a grant, which is generated from the
 * contracts, so a new scope is on the right side without a second list.
 *
 * The route that checks a code serves both sides, so its audit rows
 * cannot take their side from the route's own path.
 */
export function stepUpActorType(scope: StepUpScope): 'operator' | 'user' {
  const paths = Object.entries(stepUpRoutes)
    .filter(([, methods]) =>
      (Object.values(methods) as StepUpScope[]).includes(scope)
    )
    .map(([path]) => path)
  return paths.length > 0 && paths.every(isOpsPath) ? 'operator' : 'user'
}
